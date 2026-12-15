-- 更新图像生成默认模型，并把仍在使用旧模型名的设置迁移到新版
ALTER TABLE ai_image_settings
  ALTER COLUMN model SET DEFAULT 'gpt-image-2.6-sunburst';

UPDATE ai_image_settings
SET model = 'gpt-image-2.6-sunburst'
WHERE model = 'gpt-image-1';
