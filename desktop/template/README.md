# {{APP_NAME}} for Windows, Mac and Linux

This project makes a real program for computers. It opens {{URL}} in its own window and adds what a browser cannot do: a sign beside the clock with the number of unread messages, notifications, a small window when somebody calls, phone links that open the phone, a shortcut for the keyboard, start with the computer, and updates by itself.

App ID: `{{APP_ID}}`. Do not change it later: a new ID makes a second program beside the old one.

## Build it without a computer of your own

1. Make a **private** repository on GitHub and upload all files of this folder, also the folder `.github`.
2. In the CRM open the page Desktop app and press Make an upload key. On GitHub, under Settings, Secrets and variables, Actions, add it as `UPLOAD_KEY`.
3. Under Actions choose Installers and press Run workflow. After some minutes the page Desktop app shows a Download button for each system, and your clients see it too.

For a new version, run it again with a higher number. Installed programs fetch it by themselves. GitHub charges for minutes in private repositories above the free share, and minutes on Windows and Mac count more. Look at the prices of GitHub first.

## Signing

Without a signature everything works, but the computer warns people on the first start:

- **Windows** shows "Windows protected your PC". People press More info and then Run anyway.
- **Mac** refuses to open the program. People open System Settings, Privacy and Security, and press Open Anyway. Without a signature a Mac also cannot update the program by itself: people download the new version from {{URL}}/desktop.
- **Linux** shows no warning.

With a signature the warnings go away. On Windows this can still take some time, until enough people have installed the program. Add these secrets and run the workflow again:

| System | What you need | Secrets |
| --- | --- | --- |
| Mac | Membership in the Apple Developer Program, 99 US dollars a year. A certificate of the kind Developer ID Application, exported as `.p12` and turned into base64, and a key of App Store Connect. | `MAC_CERTIFICATE_BASE64`, `MAC_CERTIFICATE_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` |
| Windows | Azure Artifact Signing, Basic plan, 9.99 US dollars a month in December 2026, with a paid Azure subscription. Only for companies in certain countries, and for persons in the USA and Canada. Elsewhere: a code signing certificate from a certificate company. | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_ENDPOINT`, `AZURE_ACCOUNT`, `AZURE_PROFILE`, `AZURE_PUBLISHER` |

Prices and countries change: look at the pages of Apple and Microsoft before you decide. Never put a certificate or key into the repository itself.

## On your own computer

    npm install
    npm start            # tries it out
    npm run windows      # or mac, or linux: the installers are then in dist/

A program for Mac can only be made on a Mac. On Linux, the installer for Windows needs Wine. The makers of electron-builder offer a container that has it:

    docker run --rm -v "$PWD":/project -w /project electronuserland/builder:wine npm run windows

## What was tried and what was not

The Linux program was built and started with this template. The installer for Windows was built in the container above, but not on a Windows computer: nobody has installed or started it there. The Mac version, signing and a real run of the workflow were not tried. Install your first version on one computer of each kind before you give it to clients.
