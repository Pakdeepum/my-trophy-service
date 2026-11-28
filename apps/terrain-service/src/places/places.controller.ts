import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  terrainPatterns,
  type BuildingsNearPayload,
  type NearbyBuildingsRef,
  type PlaceSearchResult,
  type SearchPlacesPayload,
} from '@app/contracts';
import { PlacesService } from './places.service.js';

/**
 * TCP handlers for the landmark model picker.
 */
@Controller()
export class PlacesController {
  constructor(private readonly placesService: PlacesService) {}

  /**
   * Wikidata places for a name or a QID.
   */
  @MessagePattern(terrainPatterns.searchPlaces)
  SearchPlaces(
    @Payload() payload: SearchPlacesPayload,
  ): Promise<PlaceSearchResult[]> {
    return this.placesService.SearchPlaces(payload);
  }

  /**
   * The OSM buildings near a point (path of the stored GeoJSON).
   */
  @MessagePattern(terrainPatterns.buildingsNear)
  BuildingsNear(
    @Payload() payload: BuildingsNearPayload,
  ): Promise<NearbyBuildingsRef> {
    return this.placesService.BuildingsNear(payload);
  }
}
