# Vendored packages

`xlsx-0.20.3.tgz` is SheetJS Community Edition (Apache-2.0) exactly as published at
https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
(sha256 `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`).
SheetJS no longer publishes to npm; the last version there, 0.18.5, has two known advisories
(prototype pollution and a slow regular expression when reading a crafted file). It is kept here so an
image build does not depend on that host.
