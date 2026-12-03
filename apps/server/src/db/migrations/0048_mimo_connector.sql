-- MiMo 语音合成与语音识别合并成同一个连接器（type = mimo）。
UPDATE connectors SET type = 'mimo' WHERE type = 'mimo_tts';

-- 旧版单独的识别连接器：识别已并入 MiMo 语音，残留记录直接作废，避免出现两条同类型连接器。
UPDATE connectors
SET deleted_at = CAST(EXTRACT(EPOCH FROM NOW()) * 1000 AS BIGINT)
WHERE type = 'mimo_asr' AND deleted_at IS NULL;
