-- 服务商图标：上传的图片或按端点抓到的站点图标，存相对附件地址
ALTER TABLE ai_providers ADD COLUMN IF NOT EXISTS icon_url TEXT;
