# Security policy

Talos is early software for one trusted local user. Do not expose the local API or UI
as a public multi-user service. The SDK runs with the permissions of your Python app.

## Supported versions

The current published package is `talos-runtime 0.1.0`. Report issues affecting this
version or the latest GitHub `main`, and say which you use. Fixes may appear on `main`
before a new package release. Older commits and modified forks are not maintained
as separate versions.

## Report a vulnerability privately

Use GitHub's **Security → Report a vulnerability** if private reporting is enabled:

https://github.com/SamarthKumar3/TalosAI/security/advisories/new

If that option is unavailable, contact [SamarthKumar3](https://github.com/SamarthKumar3)
through a contact method listed on the profile to request a private channel. Do not
post vulnerability details in public issues, pull requests or comments. If no private
contact is listed, wait for a private reporting channel before sharing sensitive details.

Include the affected version or commit, prerequisites, impact, and a small redacted
reproduction. Never send real API keys, vault exports, private repositories or conversations.
This project does not promise a response deadline or offer a bug bounty.

## If a key or private information is exposed

Revoke the key at its provider and replace it in Talos. Remove exposed material from
public pages and consider copies in Git history, logs, provider records and backups.
Deleting a visible message or rotating a local file does not remove all copies.

## Data and tools

Model providers receive the messages and source excerpts needed to answer. Stopping
Docker preserves local data. Review the README's [data section](README.md#your-data).
Review imported tools and skills; sandbox restrictions reduce risk but do not make
arbitrary code safe. Direct SDK callables run with your application's permissions.
