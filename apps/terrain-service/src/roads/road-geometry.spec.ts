import { BuildOutlineHalfPlanes, type PlanePoint } from '@app/common';
import { ClipPolylineToConvex, PolylineLength } from './road-geometry.js';

// Square from -10 to 10 on both axes (counter-clockwise)
const planes = BuildOutlineHalfPlanes([
  [-10, -10],
  [10, -10],
  [10, 10],
  [-10, 10],
]);

describe('ClipPolylineToConvex', () => {
  it('keeps a line inside and cuts a crossing line at the edge', () => {
    const inside: PlanePoint[] = [
      [-5, 0],
      [5, 0],
    ];

    expect(ClipPolylineToConvex(inside, planes)).toEqual([inside]);
    expect(
      ClipPolylineToConvex(
        [
          [-20, 0],
          [0, 0],
          [0, 20],
        ],
        planes,
      ),
    ).toEqual([
      [
        [-10, 0],
        [0, 0],
        [0, 10],
      ],
    ]);
  });

  it('splits a line that leaves and enters again', () => {
    const pieces = ClipPolylineToConvex(
      [
        [-5, 0],
        [-5, 30],
        [5, 30],
        [5, 0],
      ],
      planes,
    );

    expect(pieces).toEqual([
      [
        [-5, 0],
        [-5, 10],
      ],
      [
        [5, 10],
        [5, 0],
      ],
    ]);
  });

  it('returns nothing for a line outside', () => {
    expect(
      ClipPolylineToConvex(
        [
          [20, 20],
          [30, 20],
        ],
        planes,
      ),
    ).toEqual([]);
  });
});

describe('PolylineLength', () => {
  it('adds the segment lengths', () => {
    expect(
      PolylineLength([
        [0, 0],
        [3, 4],
        [3, 10],
      ]),
    ).toBe(11);
  });
});
