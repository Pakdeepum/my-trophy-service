-- 0001_init.sql
-- Initial schema of MyTrophy on Neon (PostgreSQL 16 or later).
-- Spec: docs/database-spec.md. Never edit this file after it ran on any
-- database; add a new numbered file instead.

-- Sets update_date to the time of every update (trigger on every table)
create function set_update_date() returns trigger
language plpgsql as $$
begin
  new.update_date := now();

  return new;
end;
$$;

-- =========================================================================
-- docs_*: file types, R2 folders, which type goes to which folder, files
-- =========================================================================

-- Kind of file: its extension, MIME type and size limit
create table docs_type (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  name text not null,
  file_type text not null,
  content_type text not null,
  max_bytes bigint check (max_bytes > 0),
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index docs_type_code_key on docs_type (code) where not is_delete;

-- Folder (key prefix) in the R2 bucket; Current folders name their History
-- folder, and History folders their retention
create table docs_folder (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  name text not null,
  parent_id uuid references docs_folder (id),
  path text not null check (path ~ '^([A-Za-z0-9_-]+/)+$'),
  history_folder_id uuid references docs_folder (id),
  retention_days integer check (retention_days > 0),
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index docs_folder_code_key on docs_folder (code) where not is_delete;
create unique index docs_folder_path_key on docs_folder (path) where not is_delete;

-- Folder of each file type, with the sub path under it
-- (for example {projectId}/{modelId}/)
create table docs_type_relate (
  id uuid primary key default gen_random_uuid(),
  docs_type_id uuid not null references docs_type (id),
  docs_folder_id uuid not null references docs_folder (id),
  sub_path_pattern text not null default '',
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index docs_type_relate_type_key on docs_type_relate (docs_type_id) where not is_delete;

-- One object in R2 that a record points to
create table docs_file (
  id uuid primary key default gen_random_uuid(),
  docs_type_id uuid not null references docs_type (id),
  docs_folder_id uuid not null references docs_folder (id),
  object_key text not null,
  original_name text,
  bytes bigint not null check (bytes >= 0),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  history_date timestamptz,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index docs_file_object_key_key on docs_file (object_key) where not is_delete;
create index docs_file_history_idx on docs_file (docs_folder_id, history_date) where not is_delete;

-- =========================================================================
-- mst_*: filament catalog, base trays, landmark models
-- =========================================================================

-- Filament maker, for example Bambu Lab
create table mst_filament_brand (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  name text not null,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index mst_filament_brand_code_key on mst_filament_brand (code) where not is_delete;

-- Filament material, for example PLA; code matches FilamentMaterial
create table mst_filament_type (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  name text not null,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index mst_filament_type_code_key on mst_filament_type (code) where not is_delete;

-- One filament sold in the market; code is the old string id used by the
-- API, is_active false hides it from the picker
create table mst_filament (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(code) <= 64),
  filament_brand_id uuid not null references mst_filament_brand (id),
  filament_type_id uuid not null references mst_filament_type (id),
  product_line text not null,
  color_name text not null,
  vendor_code text,
  hex text not null check (hex ~ '^#[0-9a-fA-F]{6}$'),
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index mst_filament_code_key on mst_filament (code) where not is_delete;

-- Standalone base tray of one shape and size (15 rows)
create table mst_base (
  id uuid primary key default gen_random_uuid(),
  frame_shape text not null check (frame_shape in ('pentagon', 'square', 'hexagon', 'circle', 'ellipse')),
  size_mm integer not null check (size_mm in (100, 150, 200)),
  rim_width_mm double precision not null,
  width_mm double precision not null,
  depth_mm double precision not null,
  height_mm double precision not null,
  pocket_floor_mm double precision not null,
  triangle_count integer not null,
  volume_mm3 double precision not null,
  pipeline_version integer not null,
  stl_file_id uuid references docs_file (id),
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index mst_base_shape_size_key on mst_base (frame_shape, size_mm) where not is_delete;

-- User-uploaded 3D model that prints in place of one OSM building
create table mst_landmark_model (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  wikidata text check (wikidata ~ '^Q[0-9]+$'),
  osm_id text not null check (osm_id ~ '^(way|relation)/[0-9]+$'),
  point_lon double precision not null,
  point_lat double precision not null,
  rotation_deg integer not null check (rotation_deg between 0 and 359),
  stl_file_id uuid not null references docs_file (id),
  triangle_count integer not null,
  size_x_units double precision not null,
  size_y_units double precision not null,
  size_z_units double precision not null,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

-- =========================================================================
-- trn_*: projects, GPX uploads, generated models
-- =========================================================================

-- One project: area, frame, terrain, route, buildings, roads, nozzle,
-- material, color limit and nameplate text
create table trn_project (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  area_center_lat double precision not null,
  area_center_lon double precision not null,
  area_size_meters double precision not null,
  area_padding_pct double precision not null,
  frame_shape text not null check (frame_shape in ('pentagon', 'square', 'hexagon', 'circle', 'ellipse')),
  frame_size_mm integer not null check (frame_size_mm in (100, 150, 200)),
  terrain_exaggeration_mode text not null check (terrain_exaggeration_mode in ('auto', 'manual')),
  terrain_exaggeration double precision not null,
  terrain_target_relief_mm double precision not null,
  terrain_min_thickness_mm double precision not null,
  terrain_cell_mm double precision not null,
  route_width_mm double precision not null,
  buildings_enabled boolean not null,
  buildings_mode text not null check (buildings_mode in ('landmarks', 'cityBlocks')),
  roads_enabled boolean not null,
  print_nozzle_mm double precision not null check (print_nozzle_mm in (0.4, 0.2)),
  filament_type_id uuid not null references mst_filament_type (id),
  max_colors integer not null check (max_colors in (4, 7)),
  plate_lines text[] not null default '{}',
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

-- Catalog filament of each color slot of a project
create table trn_project_filament (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references trn_project (id),
  color_slot text not null check (color_slot in (
    'terrain', 'water', 'forest', 'green', 'urban', 'snow',
    'route', 'buildings', 'roads', 'base', 'plate', 'plateText'
  )),
  filament_id uuid not null references mst_filament (id),
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index trn_project_filament_slot_key on trn_project_filament (project_id, color_slot) where not is_delete;

-- The GPX upload of a project (one per project) and its parsed route
create table trn_gpx_file (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references trn_project (id),
  file_id uuid not null references docs_file (id),
  source text not null check (source in ('track', 'route')),
  segment_count integer not null,
  point_count integer not null,
  skipped_points integer not null,
  distance_meters double precision not null,
  bbox_min_lon double precision not null,
  bbox_min_lat double precision not null,
  bbox_max_lon double precision not null,
  bbox_max_lat double precision not null,
  route_path jsonb not null,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index trn_gpx_file_project_key on trn_gpx_file (project_id) where not is_delete;

-- One generated model of a project; stats is ModelStats, the base_* columns
-- describe its base tray (models from P6 on)
create table trn_model (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references trn_project (id),
  config_hash text not null,
  status text not null check (status in ('ready', 'failed', 'expired')),
  error_message text,
  triangle_count integer not null,
  stats jsonb not null,
  base_width_mm double precision,
  base_depth_mm double precision,
  base_height_mm double precision,
  base_pocket_floor_mm double precision,
  base_triangle_count integer,
  base_volume_mm3 double precision,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create index trn_model_project_idx on trn_model (project_id, create_date desc) where not is_delete;

-- One printable part (one filament) of a model, in modelPartOrder
create table trn_model_part (
  id uuid primary key default gen_random_uuid(),
  model_id uuid not null references trn_model (id),
  role text not null check (role in (
    'body', 'route', 'buildings', 'water', 'forest', 'green', 'urban', 'snow', 'roads'
  )),
  members text[] not null,
  part_name text,
  color_hex text not null check (color_hex ~ '^#[0-9a-fA-F]{6}$'),
  triangle_count integer not null,
  volume_mm3 double precision,
  sort_order integer not null,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index trn_model_part_role_key on trn_model_part (model_id, role) where not is_delete;

-- One stored file of a model (role and format, as in ModelFile)
create table trn_model_file (
  id uuid primary key default gen_random_uuid(),
  model_id uuid not null references trn_model (id),
  role text not null check (role in (
    'body', 'route', 'buildings', 'water', 'forest', 'green', 'urban', 'snow', 'roads',
    'base', 'model', 'parts', 'piece', 'scene'
  )),
  format text not null check (format in ('stl', '3mf', 'zip', 'glb')),
  file_id uuid not null references docs_file (id),
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index trn_model_file_role_key on trn_model_file (model_id, role, format) where not is_delete;

-- =========================================================================
-- form_*: frontend data
-- =========================================================================

-- UI text of one wording key in every language
create table form_wording (
  id uuid primary key default gen_random_uuid(),
  wording_key text not null,
  text_th text not null,
  text_en text not null,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create unique index form_wording_key_key on form_wording (wording_key) where not is_delete;

-- =========================================================================
-- logs_*: tracking
-- =========================================================================

-- One local file handled by a file migration run
create table logs_file_migration (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  source_path text not null,
  docs_file_id uuid references docs_file (id),
  object_key text,
  bytes bigint,
  checksum text,
  status text not null check (status in ('uploaded', 'skipped', 'failed')),
  error_message text,
  is_delete boolean not null default false,
  is_active boolean not null default true,
  create_by uuid,
  create_date timestamptz not null default now(),
  update_by uuid,
  update_date timestamptz not null default now()
);

create index logs_file_migration_run_idx on logs_file_migration (run_id);

-- =========================================================================
-- update_date triggers
-- =========================================================================

create trigger docs_type_update_date before update on docs_type for each row execute function set_update_date();
create trigger docs_folder_update_date before update on docs_folder for each row execute function set_update_date();
create trigger docs_type_relate_update_date before update on docs_type_relate for each row execute function set_update_date();
create trigger docs_file_update_date before update on docs_file for each row execute function set_update_date();
create trigger mst_filament_brand_update_date before update on mst_filament_brand for each row execute function set_update_date();
create trigger mst_filament_type_update_date before update on mst_filament_type for each row execute function set_update_date();
create trigger mst_filament_update_date before update on mst_filament for each row execute function set_update_date();
create trigger mst_base_update_date before update on mst_base for each row execute function set_update_date();
create trigger mst_landmark_model_update_date before update on mst_landmark_model for each row execute function set_update_date();
create trigger trn_project_update_date before update on trn_project for each row execute function set_update_date();
create trigger trn_project_filament_update_date before update on trn_project_filament for each row execute function set_update_date();
create trigger trn_gpx_file_update_date before update on trn_gpx_file for each row execute function set_update_date();
create trigger trn_model_update_date before update on trn_model for each row execute function set_update_date();
create trigger trn_model_part_update_date before update on trn_model_part for each row execute function set_update_date();
create trigger trn_model_file_update_date before update on trn_model_file for each row execute function set_update_date();
create trigger form_wording_update_date before update on form_wording for each row execute function set_update_date();
create trigger logs_file_migration_update_date before update on logs_file_migration for each row execute function set_update_date();
