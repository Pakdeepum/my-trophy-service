import { landCoverNoData, terrainTypes } from '@app/contracts';
import {
  ChooseWorldCoverLevel,
  LatToPixel,
  LonToPixel,
  WorldCoverTileName,
  classGridValueByWorldCover,
} from './worldcover-tiles.js';

describe('WorldCoverTileName', () => {
  it('names tiles by their south-west corner', () => {
    expect(WorldCoverTileName(Math.floor(18.79 / 3), Math.floor(98.98 / 3))).toBe(
      'N18E096',
    );
    expect(WorldCoverTileName(Math.floor(-1.5 / 3), Math.floor(-0.5 / 3))).toBe(
      'S03W003',
    );
    expect(WorldCoverTileName(0, 0)).toBe('N00E000');
  });
});

describe('ChooseWorldCoverLevel', () => {
  it('picks the coarsest level with pixels at most half a cell', () => {
    expect(ChooseWorldCoverLevel(40)).toMatchObject({
      width: 18000,
      samplesPerCell: 2,
    });
    expect(ChooseWorldCoverLevel(667)).toMatchObject({
      width: 1125,
      samplesPerCell: 2,
    });
  });

  it('uses the full resolution for fine cells, with at most 4 samples', () => {
    expect(ChooseWorldCoverLevel(6.5)).toMatchObject({
      width: 36000,
      samplesPerCell: 2,
    });
    expect(ChooseWorldCoverLevel(1e6).samplesPerCell).toBe(4);
  });
});

describe('pixel math', () => {
  it('counts columns from the west edge and rows from the north edge', () => {
    expect(LonToPixel(96, 36000)).toEqual({ index: 32, pixel: 0 });
    expect(LonToPixel(97.5, 36000)).toEqual({ index: 32, pixel: 18000 });
    expect(LatToPixel(19.5, 36000)).toEqual({ index: 6, pixel: 18000 });
    expect(LatToPixel(20.9999999, 36000)).toEqual({ index: 6, pixel: 0 });
    expect(LatToPixel(18.0000001, 36000).pixel).toBe(35999);
  });
});

describe('classGridValueByWorldCover', () => {
  it('maps WorldCover classes to terrain types and 0 to no data', () => {
    expect(classGridValueByWorldCover[80]).toBe(terrainTypes.indexOf('water'));
    expect(classGridValueByWorldCover[10]).toBe(terrainTypes.indexOf('forest'));
    expect(classGridValueByWorldCover[95]).toBe(terrainTypes.indexOf('forest'));
    expect(classGridValueByWorldCover[40]).toBe(terrainTypes.indexOf('green'));
    expect(classGridValueByWorldCover[50]).toBe(terrainTypes.indexOf('urban'));
    expect(classGridValueByWorldCover[70]).toBe(terrainTypes.indexOf('snow'));
    expect(classGridValueByWorldCover[60]).toBe(terrainTypes.indexOf('terrain'));
    expect(classGridValueByWorldCover[200]).toBe(terrainTypes.indexOf('terrain'));
    expect(classGridValueByWorldCover[0]).toBe(landCoverNoData);
  });
});
