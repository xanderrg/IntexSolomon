// Supplies editable defaults for Get Involved fields so older page revisions have values for newly added fields.

const getInvolvedTextFields = [
    { field_key: 'get_involved.heading', content_value: 'Take the next step' },
    {
        field_key: 'get_involved.introduction',
        content_value: 'Whether you are interested in giving, a university project, sharing expertise, or exploring a partnership, there are many ways to support SR&C’s work alongside communities in Solomon Islands.'
    },
    { field_key: 'get_involved.nav.ways', content_value: 'Ways to take part' },
    { field_key: 'get_involved.nav.university_projects', content_value: 'Student projects' },
    { field_key: 'get_involved.nav.contact', content_value: 'Contact' },
    { field_key: 'get_involved.ways_heading', content_value: 'Find a way to take part' },
    {
        field_key: 'get_involved.ways_introduction',
        content_value: 'Tell us what you are interested in, and we can start a conversation about how it may fit SR&C’s priorities.'
    },
    { field_key: 'get_involved.options.giving.heading', content_value: 'Give or provide support' },
    { field_key: 'get_involved.options.giving.summary', content_value: 'Support work in education, essential needs, and local job creation.' },
    {
        field_key: 'get_involved.options.giving.description',
        content_value: 'Financial and in-kind support can help SR&C continue work in education, essential needs, and local job creation. Get in touch to discuss giving options and current priorities.'
    },
    { field_key: 'get_involved.options.giving.cta', content_value: 'Explore giving' },
    { field_key: 'get_involved.options.partnership.heading', content_value: 'Explore a partnership' },
    { field_key: 'get_involved.options.partnership.summary', content_value: 'Partner with SR&C to support community priorities.' },
    {
        field_key: 'get_involved.options.partnership.description',
        content_value: 'Organizations and community groups can explore a partnership that supports SR&C’s mission and responds to local priorities.'
    },
    { field_key: 'get_involved.options.partnership.cta', content_value: 'Explore partnership' },
    { field_key: 'get_involved.options.expertise.heading', content_value: 'Share your skills' },
    { field_key: 'get_involved.options.expertise.summary', content_value: 'Offer relevant experience, mentoring, or professional expertise.' },
    {
        field_key: 'get_involved.options.expertise.description',
        content_value: 'Offer relevant experience, mentoring, or professional expertise to support SR&C’s programs and emerging initiatives.'
    },
    { field_key: 'get_involved.options.expertise.cta', content_value: 'Explore sharing skills' },
    { field_key: 'get_involved.options.university.heading', content_value: 'University student projects' },
    { field_key: 'get_involved.options.university.summary', content_value: 'Explore projects aligned with community needs and student skills.' },
    {
        field_key: 'get_involved.options.university.description',
        content_value: 'Review published university project opportunities and submit a proposal for one that fits your skills and interests.'
    },
    { field_key: 'get_involved.options.university.cta', content_value: 'Explore student projects' },
    {
        field_key: 'get_involved.university_projects.description',
        content_value: 'SR&C welcomes conversations about projects that align with community needs and the organization’s priorities. A project’s scope, timeline, data access, and expected deliverables should be agreed with SR&C before work begins.'
    },
    { field_key: 'get_involved.university_projects.area_education', content_value: 'Education' },
    { field_key: 'get_involved.university_projects.area_education_description', content_value: 'Explore ways to strengthen access to learning and student support.' },
    { field_key: 'get_involved.university_projects.area_community', content_value: 'Essential needs' },
    { field_key: 'get_involved.university_projects.area_community_description', content_value: 'Consider practical work related to safe homes, water, sanitation, and household support.' },
    { field_key: 'get_involved.university_projects.area_enterprise', content_value: 'Jobs and enterprise' },
    { field_key: 'get_involved.university_projects.area_enterprise_description', content_value: 'Discuss planning and skills that may support local employment and potential pilots.' },
    { field_key: 'get_involved.university_projects.heading', content_value: 'Explore university projects' },
    { field_key: 'get_involved.inquiry_heading', content_value: 'Contact SR&C' }
].map(field => ({ ...field, content_type: 'text' }));

const getInvolvedImageFieldKeys = [
    'get_involved.hero_image',
    'get_involved.options.giving.image',
    'get_involved.options.partnership.image',
    'get_involved.options.expertise.image',
    'get_involved.options.university.image'
];

function addGetInvolvedTextDefaults(fields) {
    const byKey = new Map(fields.map(field => [field.field_key, field]));
    for (const definition of getInvolvedTextFields) {
        if (byKey.has(definition.field_key)) continue;
        byKey.set(definition.field_key, {
            ...definition,
            content_id: `get-involved-default-${definition.field_key}`,
            photo_id: null
        });
    }
    return [...byKey.values()];
}

module.exports = {
    getInvolvedTextFields,
    getInvolvedImageFieldKeys,
    addGetInvolvedTextDefaults
};
