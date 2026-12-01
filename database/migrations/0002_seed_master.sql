-- 0002_seed_master.sql
-- Fixed master rows: file types, R2 folders, which type goes where, and the
-- filament materials and brands of the current catalog.
-- Spec: docs/database-spec.md. Never edit this file after it ran on any
-- database; add a new numbered file instead.

-- File types (max_bytes only where an upload has a limit)
insert into docs_type (code, name, file_type, content_type, max_bytes) values
  ('GPX', 'GPX route upload', 'gpx', 'application/gpx+xml', 20971520),
  ('ROUTE_JSON', 'Route points for model-service', 'json', 'application/json', null),
  ('MODEL_PART_STL', 'Model part STL', 'stl', 'model/stl', null),
  ('MODEL_BASE_STL', 'Model base tray STL', 'stl', 'model/stl', null),
  ('MODEL_BASE_3MF', 'Model base tray 3MF', '3mf', 'model/3mf', null),
  ('MODEL_3MF', 'Model piece 3MF', '3mf', 'model/3mf', null),
  ('MODEL_PIECE_STL', 'Model piece STL (all parts)', 'stl', 'model/stl', null),
  ('MODEL_PARTS_ZIP', 'Model STL ZIP', 'zip', 'application/zip', null),
  ('MODEL_BUNDLE_ZIP', 'Model STL ZIP with the nameplate (built at download)', 'zip', 'application/zip', null),
  ('MODEL_SCENE_GLB', 'Model GLB scene for Blender (built at download)', 'glb', 'model/gltf-binary', null),
  ('PLATE_3MF', 'Nameplate 3MF', '3mf', 'model/3mf', null),
  ('PLATE_STL', 'Nameplate STL', 'stl', 'model/stl', null),
  ('BASE_STL', 'Standalone base tray STL', 'stl', 'model/stl', null),
  ('LANDMARK_STL', 'Landmark model STL upload', 'stl', 'model/stl', 31457280);

-- Top folders of the bucket
insert into docs_folder (code, name, path) values
  ('BASE', 'Base', 'Base/'),
  ('MODEL', 'Model', 'Model/'),
  ('DOCS', 'Docs', 'Docs/');

-- History first, so Current can point to it
insert into docs_folder (code, name, parent_id, path, retention_days)
select 'MODEL_HISTORY', 'Model history', id, 'Model/History/', 15
from docs_folder where code = 'MODEL' and not is_delete;

insert into docs_folder (code, name, parent_id, path, history_folder_id)
select 'MODEL_CURRENT', 'Model current', model.id, 'Model/Current/', history.id
from docs_folder model, docs_folder history
where model.code = 'MODEL' and not model.is_delete
  and history.code = 'MODEL_HISTORY' and not history.is_delete;

-- Folder and sub path of each file type
insert into docs_type_relate (docs_type_id, docs_folder_id, sub_path_pattern)
select docs_type.id, docs_folder.id, mapping.sub_path_pattern
from (values
  ('GPX', 'MODEL_CURRENT', '{projectId}/'),
  ('ROUTE_JSON', 'MODEL_CURRENT', '{projectId}/'),
  ('MODEL_PART_STL', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_BASE_STL', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_BASE_3MF', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_3MF', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_PIECE_STL', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_PARTS_ZIP', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_BUNDLE_ZIP', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('MODEL_SCENE_GLB', 'MODEL_CURRENT', '{projectId}/{modelId}/'),
  ('PLATE_3MF', 'MODEL_CURRENT', '{projectId}/plate/'),
  ('PLATE_STL', 'MODEL_CURRENT', '{projectId}/plate/'),
  ('BASE_STL', 'BASE', 'bases/'),
  ('LANDMARK_STL', 'BASE', 'landmark-models/')
) as mapping (type_code, folder_code, sub_path_pattern)
join docs_type on docs_type.code = mapping.type_code and not docs_type.is_delete
join docs_folder on docs_folder.code = mapping.folder_code and not docs_folder.is_delete;

-- Filament materials (codes match FilamentMaterial)
insert into mst_filament_type (code, name) values
  ('pla', 'PLA'),
  ('petg', 'PETG');

-- Filament brands of the current catalog (code is the filament id prefix)
insert into mst_filament_brand (code, name) values
  ('bambu', 'Bambu Lab');
