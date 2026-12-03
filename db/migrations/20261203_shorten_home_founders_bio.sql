-- Shorten the original seeded bio while preserving any edits made in the CMS.
UPDATE page_content AS bio
SET content_value = $short_bio$Corey and Janis Lindley founded Solomon Rise & Care Association with local Solomon Islanders after seeing the needs of families during an 18-month mission for The Church of Jesus Christ of Latter-day Saints. They continue to fund the organization and see that support as part of their faith and responsibility to help communities in the Solomon Islands build lives of dignity and self-reliance.

Corey held leadership roles at Nu Skin Enterprises and doTERRA International, including serving as CEO of doTERRA. Janis founded and supports several charities, including Bridle Up Hope Mapleton, which helps girls and women through work with horses. They have eight children and 31 grandchildren and enjoy running, horseback riding, golf, and spending time with family.$short_bio$
FROM pages AS p
JOIN page_revision AS pr ON pr.revision_id = p.published_revision_id
WHERE p.page_name = 'home'
    AND pr.status = 'published'
    AND bio.revision_id = pr.revision_id
    AND bio.field_key = 'home.founders_bio'
    AND bio.content_value = $original_bio$Corey and Janis Lindley have spent decades helping families around the world build lives of dignity and self-reliance. Together, and with support of local Solomon Islander citizens, they founded and continue to fund Solomon Rise & Care Association (SRCA) to solve the complex set of humanitarian issues they observed while living in the Solomon Islands on an 18-month mission for the Church of Jesus Christ of Latter-day Saints.

Corey built his career scaling multiple billion-dollar businesses in the wellness industry, including Nu Skin Enterprises (NYSE: NUS) where he was CFO and doTERRA International where he served as both CFO and CEO. Janis previously founded and supports several charities including Bridle Up Hope Mapleton, an equine therapy non-profit focused entity that blends the healing power of connecting with horses with the proven principles of The 7 Habits® to create life-changing experiences for girls and women.

They love the people in the Solomon Islands and know that God loves them too. They feel a deep sense of stewardship over the resources that God has blessed them with and are committed to using a portion of those resources to help uplift communities in the Solomon Islands.

Corey and Janis have 8 children and 31 grandchildren, and they enjoy running, horse riding, golf, and spending time with their family.$original_bio$;
