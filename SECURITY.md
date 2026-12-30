# Security Policy

## Supported Versions

Security fixes are applied to the latest state of the default branch (`main`) and deployed to the live GitHub Pages app (`v1.x`).

| Version | Supported |
| ------- | --------- |
| `main` / latest `v1.x` | :white_check_mark: |
| Older snapshots | :x: |

## Privacy & Client-Side Architecture

The Mobile AR Coach PWA runs **100% client-side** in the browser using WebAssembly and an offline-first Service Worker:

- There is no backend server, user account system, or analytics collection.
- Camera frames and board photos are processed locally on the user's device and are never uploaded.
- Lighting calibration preferences are stored locally in `localStorage`.

## Reporting a Vulnerability

If you discover a security vulnerability in this repository or the deployed PWA, **please do not open a public issue**.

Instead, report it privately via **GitHub Security Advisories**:

1. Open the repository's **Security** tab at `https://github.com/n0531m/blokus-playbook/security/advisories`.
2. Click **Report a vulnerability**.
3. Include a clear description, reproduction steps, and affected component/browser/OS details.

We will acknowledge reports as promptly as possible and coordinate a fix before public disclosure.
