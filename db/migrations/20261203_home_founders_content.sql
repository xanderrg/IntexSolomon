-- Seed the editable founders fields on the current published homepage.
-- Use the existing story field's content type and preserve existing founder edits.
WITH published_home AS (
    SELECT pr.revision_id, story.content_type
    FROM pages AS p
    JOIN page_revision AS pr ON pr.revision_id = p.published_revision_id
    JOIN page_content AS story ON story.revision_id = pr.revision_id
        AND story.field_key = 'organization.about'
    WHERE p.page_name = 'home' AND pr.status = 'published'
), founder_fields (field_key, content_value) AS (
    VALUES
        ('home.founders_heading', 'Our Founders'),
        ('home.founders_bio', $bio$Corey and Janis Lindley have spent decades helping families around the world build lives of dignity and self-reliance. Together, and with support of local Solomon Islander citizens, they founded and continue to fund Solomon Rise & Care Association (SRCA) to solve the complex set of humanitarian issues they observed while living in the Solomon Islands on an 18-month mission for the Church of Jesus Christ of Latter-day Saints.

Corey built his career scaling multiple billion-dollar businesses in the wellness industry, including Nu Skin Enterprises (NYSE: NUS) where he was CFO and doTERRA International where he served as both CFO and CEO. Janis previously founded and supports several charities including Bridle Up Hope Mapleton, an equine therapy non-profit focused entity that blends the healing power of connecting with horses with the proven principles of The 7 Habits® to create life-changing experiences for girls and women.

They love the people in the Solomon Islands and know that God loves them too. They feel a deep sense of stewardship over the resources that God has blessed them with and are committed to using a portion of those resources to help uplift communities in the Solomon Islands.

Corey and Janis have 8 children and 31 grandchildren, and they enjoy running, horse riding, golf, and spending time with their family.$bio$)
)
-- Populate page_content using the rows or query defined below.
INSERT INTO page_content (revision_id, field_key, content_type, content_value)
SELECT home.revision_id, field.field_key, home.content_type, field.content_value
FROM published_home AS home
CROSS JOIN founder_fields AS field
WHERE NOT EXISTS (
    SELECT 1
    FROM page_content AS existing
    WHERE existing.revision_id = home.revision_id
        AND existing.field_key = field.field_key
);
