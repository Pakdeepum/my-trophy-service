/**
 * GPX upload rules shared by the gateway and the frontend.
 */
export const gpxUpload = {
  fieldName: 'gpx',
  extension: '.gpx',
  maxBytes: 20 * 1024 * 1024,
  maxNameLength: 120,
} as const;
