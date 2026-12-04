-- Add the supplied photo library assets and accessible descriptions.
-- Existing photo IDs are preserved; rerunning this script refreshes alt_text.

BEGIN;

WITH requested_files (s3_file_key, alt_text) AS (
    VALUES
        ('6bf1319f1b35ef26910892b068e6ba71.JPG', 'Three children sit together in a blue hammock beneath broad tropical leaves.'),
        ('att.o73oGpBNkwalmL7cXyiRgREhMrw4HA92C1igotfdAQ8.JPG', 'A woman in a floral dress stands inside a timber-framed home.'),
        ('att.arrakRFO3xe0sl_c6SS050AvA3h2XmZ7zlnOuARcAjo.JPG', 'Two girls stand beside water containers in a yard, with laundry hanging behind them.'),
        ('att.Pe-TiqEf6PSYzOUjXaol_YMMEWfH148h8-Y6xZ4RAbI.JPG', 'Children gather beneath a boat on a rocky beach beside the sea.'),
        ('att.DQdi3pe_p8W6gxQPFwomdEwxqVSwQiOAdD2iTKS-wRw.JPG', 'A woman stands beside wash basins and buckets outside a raised home.'),
        ('att.tUupgdY_z2UhWc_NnBtbDeDVCG1vCLE3AU0N2ZdARxk.JPG', 'Children sit on a rocky shoreline while others play near the water.'),
        ('att.hgLHD1X2jdIqIZ87TTlMCKlTbfPZACWyhevqGyEn0sw.JPG', 'Two boys stand on a rocky beach; one holds a long wooden board, and another person stands on a nearby rock.'),
        ('att.UiJVnUxLEF1zL5r02HqUHISaymgTZj9rLZjY2UYJNfM.JPG', 'A wooden pier extends toward homes along a tropical village shoreline.'),
        ('att.iLcC8GGghAuheXWSBV8y3xzZ2Ked4H8kK4pJc6gYrc0.JPEG', 'Children climb and sit in the branches of a leafy tree.'),
        ('att.Ljwb4zSTZG9ITpHHUqe4dTI8ORyU1WRVUFcnx-LotY8.JPG', 'An older woman sits on a wooden porch while two dogs rest nearby.'),
        ('C4C7A92C-47DB-4C67-891E-4F5F0E1718A2.JPG', 'Community members work together to move a large water tank up a hillside.'),
        ('att.WLOJMS-eQR1XUAz_jufJBEx9vQPhBPklcABpA8gPAac.JPG', 'A smiling woman poses beside a hedge of red flowers.'),
        ('EC204BE1-A513-4E1D-B9CA-C657BDBD2599.JPG', 'Children and adults gather on a village path beside a thatched home.'),
        ('Corey & Janis - 2.jpeg', 'A large group poses together on a rocky beach beneath a broad tree.'),
        ('Corey & Janis - 1.JPG', 'A group of adults and children poses beside a donated water tank.'),
        ('EAC954C5-E11E-4F32-B4C2-547028389D7F.JPG', 'Two community members and a visitor stand beside a water tank donated by the Church of Jesus Christ of Latter-day Saints.'),
        ('Completed Sink.JPG', 'A child peeks over a concrete wash basin beside an outdoor faucet.'),
        ('Education - 1.JPG', 'Students in green uniforms sit at classroom desks while adults visit the room.'),
        ('Education - 2.JPG', 'A large group of students in green uniforms and several adults pose outside a school.'),
        ('Field Officers.JPG', 'Two field officers in matching blue polo shirts smile for a photo on a porch.'),
        ('Home Construction.JPG', 'A worker stands beside the timber frame of a raised home under construction among banana trees.'),
        ('Home Repair - After.JPG', 'A completed raised home with bright blue siding, a brown porch, and a water tank beside it.'),
        ('Home Repair - Before.JPG', 'A small, weathered shelter made from corrugated metal panels and wooden supports.'),
        ('IMG_3438.JPG', 'A woman carries a child on her shoulders across a narrow wooden walkway through dense greenery.'),
        ('IMG_3522.JPG', 'A young woman holds a sleeping baby in a grassy yard with laundry hanging behind them.'),
        ('IMG_8931.jpg', 'Three men pose for a selfie inside an office.'),
        ('IMG_8950.jpg', 'A large water tank marked 5,000 liters stands on a concrete-block platform beside a blue building.'),
        ('IMG_8953.jpg', 'Community members and workers gather outside a building beside a large water tank.'),
        ('IMG_8955.jpg', 'Four men pose beside a large water tank and a newly built block platform.'),
        ('IMG_8956.jpg', 'Four men stand together in front of a large water tank.'),
        ('IMG_8957.jpg', 'Workers prepare a construction site beside a rocky hillside.'),
        ('IMG_8962.jpg', 'A worker shovels wet concrete while others help pour a foundation.'),
        ('IMG_8968.jpg', 'Workers lay concrete blocks for a foundation on a rocky hillside.'),
        ('IMG_8999.jpg', 'Two men pose together outside a glass-fronted building.'),
        ('New Bathroom.jpg', 'An unfinished bathroom with a toilet, shower fixtures, a louvered window, and construction supplies.'),
        ('Water Tank - 1.JPG', 'Four men pose beside a large water tank marked as a donation from the Church of Jesus Christ of Latter-day Saints.'),
        ('Small business classes.JPG', 'Participants gather around tables for a small-business class in a wood-paneled room.'),
        ('WASH Station.JPG', 'Children and adults gather beside a large blue water tank outside a home.'),
        ('Water Tank - 3.JPG', 'Community workers pose beneath a timber roof frame beside a large water tank.'),
        ('Water Tank - 2.JPG', 'Two women pose in front of a large donated water tank.'),
        ('Office Team.jpg', 'A group of colleagues pose together in an office.')
), updated AS (
    UPDATE public.photo_library AS existing
    SET alt_text = requested_files.alt_text
    FROM requested_files
    WHERE existing.s3_file_key = requested_files.s3_file_key
    RETURNING existing.s3_file_key
)
-- Populate public.photo_library using the rows or query defined below.
INSERT INTO public.photo_library (s3_file_key, alt_text)
SELECT requested_files.s3_file_key, requested_files.alt_text
FROM requested_files
WHERE NOT EXISTS (
    SELECT 1
    FROM public.photo_library AS existing
    WHERE existing.s3_file_key = requested_files.s3_file_key
)
RETURNING photo_id, s3_file_key, alt_text;

COMMIT;
