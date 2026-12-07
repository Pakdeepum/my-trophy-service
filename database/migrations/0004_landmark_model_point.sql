-- 0004_landmark_model_point.sql
-- A landmark model can stand on a point picked on the map instead of an OSM
-- building (a monument such as the Giant Swing is not in the building
-- data). Such a model has no osm_id. The check on osm_id still holds for
-- the models that replace a building (a null value passes a check).
-- Spec: docs/database-spec.md. Never edit this file after it ran on any
-- database; add a new numbered file instead.

alter table mst_landmark_model alter column osm_id drop not null;
