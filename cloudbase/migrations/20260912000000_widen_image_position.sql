-- 单次提交图片上限从 12 放宽到 100:position 约束 0-11 → 0-199(存储余量,接口上限仍为 100)。

ALTER TABLE submission_images
  DROP CONSTRAINT IF EXISTS submission_images_position_check;
ALTER TABLE submission_images
  ADD CONSTRAINT submission_images_position_check CHECK (position BETWEEN 0 AND 199);

ALTER TABLE submission_draft_images
  DROP CONSTRAINT IF EXISTS submission_draft_images_position_check;
ALTER TABLE submission_draft_images
  ADD CONSTRAINT submission_draft_images_position_check CHECK (position BETWEEN 0 AND 199);
