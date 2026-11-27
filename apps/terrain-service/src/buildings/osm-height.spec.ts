import {
  ParseOsmLength,
  ParseOsmLevels,
  ResolveBuildingHeight,
} from './osm-height.js';

describe('ParseOsmLength', () => {
  it.each([
    ['12', 12],
    ['12.5', 12.5],
    ['12 m', 12],
    ['12m', 12],
    ['12 metres', 12],
    ['12,5', 12.5],
    ['~10', 10],
    ['10;12', 10],
  ])('parses %s as %d m', (value, meters) => {
    expect(ParseOsmLength(value)).toBeCloseTo(meters, 6);
  });

  it('parses feet and feet + inches', () => {
    expect(ParseOsmLength('40 ft')).toBeCloseTo(12.192, 6);
    expect(ParseOsmLength("40'")).toBeCloseTo(12.192, 6);
    expect(ParseOsmLength(`10'6"`)).toBeCloseTo(3.2004, 6);
  });

  it.each([undefined, '', 'tall', '0', '-5', '1200', '12 km'])(
    'rejects %s',
    (value) => {
      expect(ParseOsmLength(value)).toBeNull();
    },
  );
});

describe('ParseOsmLevels', () => {
  it('reads the leading number', () => {
    expect(ParseOsmLevels('3')).toBe(3);
    expect(ParseOsmLevels('2.5')).toBe(2.5);
    expect(ParseOsmLevels('4;5')).toBe(4);
  });

  it('rejects missing, zero and huge values', () => {
    expect(ParseOsmLevels(undefined)).toBeNull();
    expect(ParseOsmLevels('0')).toBeNull();
    expect(ParseOsmLevels('many')).toBeNull();
    expect(ParseOsmLevels('500')).toBeNull();
  });
});

describe('ResolveBuildingHeight', () => {
  it('prefers height, then levels x 3 m, then 6 m', () => {
    expect(
      ResolveBuildingHeight({ height: '20', 'building:levels': '2' }),
    ).toEqual({ heightM: 20, heightSource: 'height' });
    expect(ResolveBuildingHeight({ 'building:levels': '4' })).toEqual({
      heightM: 12,
      heightSource: 'levels',
    });
    expect(ResolveBuildingHeight({ height: 'unknown' })).toEqual({
      heightM: 6,
      heightSource: 'default',
    });
  });
});
