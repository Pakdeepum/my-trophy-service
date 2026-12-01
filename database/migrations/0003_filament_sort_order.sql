-- 0003_filament_sort_order.sql
-- Order of the filaments in the picker. The catalog lists colors by color
-- family (white, beige, gray, yellow, ...), not by name; the seed merge on
-- start sets each seed filament's position. Filaments that are not in the
-- seed sort after them.
-- Spec: docs/database-spec.md. Never edit this file after it ran on any
-- database; add a new numbered file instead.

alter table mst_filament add column sort_order integer not null default 1000000;
