//! 自研更新的桌面端通道。
//!
//! 版本信息、签名文件都由前端按平台拉取，这里只做三件事：
//! 代理网络请求（WebView 的 fetch 会被 GitHub 的 CORS 拦掉）、
//! 探测镜像延迟、把拼好的发布信息交给 updater 内核做签名校验与安装。
//!
//! 移动端不编译这些命令的实现，注册的是直接返回错误的桩，
//! 这样命令列表在所有平台保持一致。

use serde::Serialize;
use tauri::{AppHandle, Runtime};

/// 下载进度事件，载荷是累计字节数与总字节数（未知时为 0）
const PROGRESS_EVENT: &str = "update-progress";

#[cfg(desktop)]
type ProgressPayload = DesktopProgressPayload;

#[cfg(desktop)]
#[derive(Clone, Serialize)]
struct DesktopProgressPayload {
    downloaded: u64,
    total: u64,
}

/// 当前安装包是联网版还是一体版，决定前端用哪份发布清单
#[tauri::command]
pub fn update_variant<R: Runtime>(app: AppHandle<R>) -> String {
    let identifier = app.config().identifier.clone();
    if identifier.ends_with(".integrated") {
        "integrated".into()
    } else {
        "regular".into()
    }
}

/// 拉取文本（发布信息 JSON 或 .sig 签名文件）。内容是否可信由前端解析与签名校验决定。
#[tauri::command]
pub async fn update_fetch(url: String, timeout_ms: u64) -> Result<String, String> {
    #[cfg(desktop)]
    {
        desktop::fetch(url, timeout_ms).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (url, timeout_ms);
        Err("当前平台不支持应用内更新".into())
    }
}

/// 探测镜像延迟（毫秒）。只计到响应头返回为止，不读响应体。
#[tauri::command]
pub async fn update_probe(url: String, timeout_ms: u64) -> Result<u64, String> {
    #[cfg(desktop)]
    {
        desktop::probe(url, timeout_ms).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (url, timeout_ms);
        Err("当前平台不支持应用内更新".into())
    }
}

/// 下载并安装。下载地址已经由前端改写成选定镜像，
/// 签名校验、下载与平台安装逻辑全部沿用 updater 内核。
#[tauri::command]
pub async fn update_install<R: Runtime>(
    app: AppHandle<R>,
    raw_json: serde_json::Value,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        desktop::install(app, raw_json).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, raw_json);
        Err("当前平台不支持应用内更新".into())
    }
}

#[cfg(desktop)]
mod desktop {
    use std::time::{Duration, Instant};

    use serde_json::Value;
    use tauri::{AppHandle, Emitter, Runtime};
    use tauri_plugin_updater::UpdaterExt;

    use super::{ProgressPayload, PROGRESS_EVENT};

    /// 进度上报的最小间隔，避免每个分片都跨进程序列化一次
    const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

    /// 统一带上常规 UA：部分镜像会拒绝默认的 reqwest UA
    fn http_client(timeout_ms: u64) -> Result<reqwest::Client, String> {
        // rustls 不装默认 provider 会在建连接时 panic；updater 内核也是同样的兜底
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms))
            .user_agent("NenoChat-Updater")
            .build()
            .map_err(|e| format!("初始化网络客户端失败：{e}"))
    }

    pub(super) async fn fetch(url: String, timeout_ms: u64) -> Result<String, String> {
        let client = http_client(timeout_ms)?;
        let response = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("请求失败：{e}"))?;

        let status = response.status();
        if !status.is_success() {
            return Err(format!("服务器返回 {status}"));
        }
        response.text().await.map_err(|e| format!("读取响应失败：{e}"))
    }

    pub(super) async fn probe(url: String, timeout_ms: u64) -> Result<u64, String> {
        let client = http_client(timeout_ms)?;
        let started = Instant::now();
        // 用 GET 而不是 HEAD：不少镜像只实现了 GET，HEAD 会直接 405
        let response = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("探测失败：{e}"))?;

        let status = response.status();
        drop(response);
        if !status.is_success() {
            return Err(format!("探测返回 {status}"));
        }
        Ok(started.elapsed().as_millis() as u64)
    }

    pub(super) async fn install<R: Runtime>(
        app: AppHandle<R>,
        raw_json: Value,
    ) -> Result<(), String> {
        let updater = app
            .updater_builder()
            .build()
            .map_err(|e| format!("初始化更新器失败：{e}"))?;

        let update = updater
            .restore_update(raw_json)
            .map_err(|e| format!("发布信息无效：{e}"))?
            .ok_or_else(|| "当前版本已是最新".to_string())?;

        let emitter = app.clone();
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now() - PROGRESS_INTERVAL;

        update
            .download_and_install(
                move |chunk_len, content_length| {
                    downloaded += chunk_len as u64;
                    if last_emit.elapsed() < PROGRESS_INTERVAL {
                        return;
                    }
                    last_emit = Instant::now();
                    let _ = emitter.emit(
                        PROGRESS_EVENT,
                        ProgressPayload {
                            downloaded,
                            total: content_length.unwrap_or(0),
                        },
                    );
                },
                || {},
            )
            .await
            .map_err(|e| format!("下载或安装失败：{e}"))?;

        let _ = app.emit(
            PROGRESS_EVENT,
            ProgressPayload {
                downloaded,
                total: downloaded,
            },
        );
        Ok(())
    }
}
