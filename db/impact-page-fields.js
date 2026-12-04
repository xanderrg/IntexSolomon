// Supplies editable defaults for the Our Impact page without requiring an existing revision to contain every field.

const impactPageFields = [
    { field_key: 'impact.hero_image', content_type: 'image', content_value: '' },
    { field_key: 'impact.heading', content_type: 'text', content_value: 'Our Impact' },
    {
        field_key: 'impact.introduction', content_type: 'text',
        content_value: 'Explore SR&C’s work in education, clean water and shelter, food support, and job creation. The snapshot below is calculated from approved field reports and published projects and businesses.'
    },
    { field_key: 'impact.nav.snapshot', content_type: 'text', content_value: 'Snapshot' },
    { field_key: 'impact.nav.map', content_type: 'text', content_value: 'Map' },
    { field_key: 'impact.nav.projects', content_type: 'text', content_value: 'Projects & Businesses' },
    { field_key: 'impact.snapshot.heading', content_type: 'text', content_value: 'A snapshot of SR&C’s reach' },
    { field_key: 'impact_map.heading', content_type: 'text', content_value: 'Impact map' },
    {
        field_key: 'impact_map.introduction', content_type: 'text',
        content_value: 'Explore approved SR&C projects and businesses across the Solomon Islands by location. Select a map point to see the related work, photos, and impact.'
    },
    { field_key: 'impact_map.recenter_button', content_type: 'text', content_value: 'Recenter map' },
    {
        field_key: 'impact_map.help', content_type: 'text',
        content_value: 'Keyboard: Tab to the map, pins, and controls. With the map focused, use arrow keys to pan and + or − to zoom. Press Enter or Space on a pin to open its details.'
    },
    { field_key: 'impact_map.locations_heading', content_type: 'text', content_value: 'Locations shown on the map' },
    { field_key: 'impact.projects.heading', content_type: 'text', content_value: 'Projects & Businesses' },
    ...[
        {
            pillar: 'education', name: 'Education', cards: [
                ['school_fee_support', 'School Fee Support', 'Help families cover school fees so students can stay enrolled.', 'https://images.unsplash.com/photo-1503676260728-1c00da094a0b'],
                ['classroom_supply_kits', 'Classroom Supply Kits', 'Provide books, uniforms, and basic supplies for the school year.', 'https://images.pexels.com/photos/159711/books-bookstore-book-reading-159711.jpeg'],
                ['after_school_mentoring', 'After-School Mentoring', 'Pair students with local mentors for tutoring and study support.', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac']
            ]
        },
        {
            pillar: 'basic_needs', name: 'Basic Human Needs', cards: [
                ['household_water_stations', 'Household Water Stations', 'Install rainwater tanks and sanitation facilities for households.', 'https://images.unsplash.com/photo-1437482078695-73f5ca6c96e2'],
                ['safe_home_repairs', 'Safe Home Repairs', 'Repair roofs, floors, and walls for families who need a safer place to live.', 'https://images.unsplash.com/photo-1504307651254-35680f356dfd'],
                ['household_food_support', 'Household Food Support', 'Deliver staple foods to households facing a gap in income.', 'https://images.unsplash.com/photo-1586201375761-83865001e31c']
            ]
        },
        {
            pillar: 'job_creation', name: 'Job Creation', cards: [
                ['island_harvest_produce', 'Island Harvest Produce', 'A produce business that grows and supplies vegetables to local markets.', 'https://images.unsplash.com/photo-1542838132-92c53300491e'],
                ['harbour_cafe', 'Harbour Café', 'A café that provides paid roles in food preparation and customer service.', 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb'],
                ['community_builders_workshop', 'Community Builders Workshop', 'A carpentry business that employs and trains local workers.', 'https://images.pexels.com/photos/5974059/pexels-photo-5974059.jpeg']
            ]
        }
    ].flatMap(({ pillar, name, cards }) => [
        { field_key: `impact.pillars.${pillar}`, content_type: 'text', content_value: name },
        ...cards.flatMap(([slug, cardName, summary, photo]) => [
            { field_key: `impact.projects.${slug}.name`, content_type: 'text', content_value: cardName },
            { field_key: `impact.projects.${slug}.summary`, content_type: 'text', content_value: summary },
            { field_key: `impact.projects.${slug}.image`, content_type: 'image', content_value: photo }
        ])
    ])
];

function addImpactPageDefaults(fields, heroPhotoId = null) {
    const byKey = new Map(fields.map(field => [field.field_key, field]));
    for (const definition of impactPageFields) {
        if (byKey.has(definition.field_key)) continue;
        byKey.set(definition.field_key, {
            ...definition,
            content_id: `impact-default-${definition.field_key}`,
            photo_id: definition.field_key === 'impact.hero_image' ? heroPhotoId : null
        });
    }
    return [...byKey.values()];
}

module.exports = { impactPageFields, addImpactPageDefaults };
