-- Add People Served alongside School Registrations for existing databases.
INSERT INTO public.project_metrics (project_type_id, metric_id)
SELECT project_type.project_type_id, metric_type.metric_id
FROM public.project_type
CROSS JOIN public.metric_type
WHERE lower(trim(project_type.project_type_name)) = 'school fee support'
  AND lower(trim(metric_type.metric_type_name)) = 'people served'
ON CONFLICT (project_type_id, metric_id) DO NOTHING;
