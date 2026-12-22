import * as XLSX from 'xlsx';

/** The advisories fixed in 0.19.3 (prototype pollution) and 0.20.2 (slow regular expression): an uploaded file reaches this parser. */
it('reads uploaded spreadsheets with a SheetJS version that has no known advisory', () => {
  const [major, minor, patch] = XLSX.version.split('.').map(Number);
  expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(20_002);
});
