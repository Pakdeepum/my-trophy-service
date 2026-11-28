import type {
  NearbyBuildingFeature,
  NearbyBuildings,
  OsmFamePlace,
  StoredOsmData,
} from '@app/contracts';
import { buildingAttribution } from '../buildings/building-layer.js';
import { RingCentroid } from '../buildings/footprint-enlarge.js';
import { PointInRing } from '../buildings/footprint-geometry.js';

/**
 * Name and QID of the named place a building stands in: the first area
 * (one with a `wikidata` tag first) whose outer ring holds the building's
 * center, else the first node inside the building's outer ring.
 */
function PlaceOf(
  outerRing: [number, number][],
  areas: OsmFamePlace[],
  nodes: OsmFamePlace[],
): { name?: string; wikidata?: string } | null {
  const center = RingCentroid(outerRing);
  const area = areas.find(
    (place) => place.rings && PointInRing(center, place.rings[0]),
  );
  const node = area
    ? undefined
    : nodes.find((place) => place.point && PointInRing(place.point, outerRing));
  const place = area ?? node;

  if (!place) {
    return null;
  }

  return {
    ...(place.tags.name ? { name: place.tags.name } : {}),
    ...(place.tags.wikidata ? { wikidata: place.tags.wikidata } : {}),
  };
}

/**
 * The OSM buildings of a nearby query as GeoJSON, for picking the building
 * a landmark model replaces. Each keeps its rings as they came from OSM
 * (closed, outer counter-clockwise first), its osmId, height, own name and
 * QID, and the name and QID of the named place it stands in.
 */
export function BuildNearbyBuildings(osm: StoredOsmData): NearbyBuildings {
  const areas = osm.famePlaces
    .filter((place) => place.kind === 'area')
    .sort(
      (a, b) =>
        Number(Boolean(b.tags.wikidata)) - Number(Boolean(a.tags.wikidata)),
    );
  const nodes = osm.famePlaces.filter((place) => place.kind === 'node');
  const features = osm.buildings.map((building): NearbyBuildingFeature => {
    const place = PlaceOf(building.rings[0], areas, nodes);

    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: building.rings },
      properties: {
        osmId: building.osmId,
        heightM: building.heightM,
        ...(building.tags.name ? { name: building.tags.name } : {}),
        ...(building.tags.wikidata ? { wikidata: building.tags.wikidata } : {}),
        ...(place?.name ? { placeName: place.name } : {}),
        ...(place?.wikidata ? { placeWikidata: place.wikidata } : {}),
      },
    };
  });

  return {
    type: 'FeatureCollection',
    bbox: osm.bbox,
    features,
    attribution: buildingAttribution,
  };
}
