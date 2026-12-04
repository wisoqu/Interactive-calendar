# Security policy

## Reporting a vulnerability

Please use the private GitHub advisory form:

<https://github.com/wisoqu/Interactive-calendar/security/advisories/new>

Do not open a public issue for a vulnerability that can expose accounts, session
cookies, personal data or the SQLite database. Include the affected version or
commit, reproduction steps and the impact you observed.

The machine-readable contact file is available at
`https://<your-domain>/.well-known/security.txt`.

## Supported versions

Security fixes are prepared for the current `main` branch and the latest
production release. Old commits are not backported; update with `update.sh`.

## Scope

The application is a single-origin SPA with cookie sessions, SQLite and an
optional Nginx/Certbot installation. Reports about the installer, Docker image,
backup/update scripts and Nginx configuration are in scope as well as the API and
frontend.
