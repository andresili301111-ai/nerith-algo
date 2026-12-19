# Security Policy

## Supported versions

Security fixes are currently accepted for the latest code on the `main` branch.

## Reporting a vulnerability

Please do not publish exploit details, credentials, personal data, or an unpatched vulnerability in a public issue or pull request.

Use GitHub's **Report a vulnerability** option in the repository's Security tab when private vulnerability reporting is available. If that option is unavailable, contact the repository owner privately through their GitHub profile before sharing technical details.

Include the affected component, impact, reproduction steps, and a suggested mitigation when safe to do so. Do not include real API keys, passwords, exchange credentials, or other secrets in the report.

## Repository security expectations

- Changes to `main` should be reviewed by the repository owner.
- Third-party pull request workflows must not receive secrets or write-capable tokens.
- Secrets must be stored in GitHub Actions secrets or an appropriate secret manager, never committed to the repository.
- Reported credentials must be revoked and rotated; deleting them from the current tree is not sufficient if they appeared in Git history.
- NERITH ALGO's current web interface is a prototype and must not be treated as a live trading or custody service.
