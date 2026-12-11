# Publishing and operating Nexera

Start a new repository from the reviewed public source export. Configure a public commit identity before the first commit. GitHub offers a `noreply` address under account email settings.

The source uses example app identifiers and service origins. Each operator configures their own server, MySQL schema, SMTP relay, and optional OAuth providers. Mobile distribution uses the operator's own app identifiers, store accounts, and signing identity. [Self-hosting guide](../README.md) · [Keynivo build guide](keynivo/deployment.md)

Keep production access in your private release systems. A public repository can run source checks with read-only permissions. Use a separate private build and deployment workflow with restricted approvers for production credentials, app signing and upload, and server deployments. Configure the database to accept connections from the service hosts that require access.

Enable private vulnerability reporting on the repository and review the source archive for secrets and personal data before release. [Security reporting](../SECURITY.md)

[Licensing scope](../LICENSING.md) documents the licenses and third-party notices. For an applicable modified AGPL deployment, provide users access to its corresponding source as described in [AGPL section 13](https://www.gnu.org/licenses/agpl-3.0.en.html#section13).
