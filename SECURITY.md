# Security Policy

## Supported Deployments

| Surface | URL | Status |
| --- | --- | --- |
| Production Web App | https://gsoil.vercel.app | Active |
| Public API & Edge Tile Cache | https://global-soil-explorer.irushee.workers.dev/v1 | Active |
| Repository `main` branch | https://github.com/IRushee/global-soil-explorer | Active |

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories instead of opening a public issue:

- **Report privately**: https://github.com/IRushee/global-soil-explorer/security/advisories/new
- **Machine-readable contact**: https://gsoil.vercel.app/.well-known/security.txt

Include:
1. Affected endpoint, file path, or URL (`gsoil.vercel.app` or API route).
2. Clear reproduction steps or proof-of-concept request.
3. Expected security impact.

We aim to acknowledge reports within 72 hours and patch confirmed vulnerabilities promptly.

## Architecture & Scope Notes

- Global Soil Explorer is a read-only scientific Web GIS serving public FAO HWSD v2.0 data.
- There are no user accounts, authentication tokens, cookies, or personal databases on the server.
- Good-faith security research against `gsoil.vercel.app` that avoids denial-of-service traffic or automated fuzzing of third-party upstream providers (OpenStreetMap Nominatim, Photon, Esri basemaps) is welcome.
