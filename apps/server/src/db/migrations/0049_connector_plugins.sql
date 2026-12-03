-- 外部连接器插件索引
-- 清单与入口文件存放在 <DATA_DIR>/connectors/<id>/，这张表只记录已安装的插件与上次失败原因，
-- 便于后台列目录、排查加载问题，不在运行时参与鉴权。
CREATE TABLE IF NOT EXISTS connector_plugins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  api_version INTEGER NOT NULL,
  -- 入口文件名（相对插件目录），例如 index.mjs
  entry TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  installed_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  last_error TEXT
);
