# Security Policy

## Reporting a vulnerability

Please use GitHub's private security advisory feature when reporting a vulnerability. Do not include production credentials, LDAP exports, employee data, email content, database files, or internal network details in a public issue.

## Deployment guidance

- Keep `.env`, SQLite data, logs, certificates, and backups outside Git.
- Use a read-only LDAP service account.
- Enable OIDC in production and use a strong, unique session secret.
- Keep SMTP in dry-run mode until delivery has been verified.
- Run the service behind a trusted TLS reverse proxy.
- Back up the database and environment configuration before upgrades.
