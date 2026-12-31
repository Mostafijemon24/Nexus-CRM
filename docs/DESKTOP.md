# The program for Windows, Mac and Linux

Your clients can already install the CRM from the browser. This guide is for a real program with an installer, your name and your icon.

## What it does

A sign beside the clock with the number of unread messages, notifications, a small window when somebody calls, phone links on web pages that open the phone, a shortcut for the keyboard, start with the computer, and updates by itself. The program must run for this. It may be closed to the sign beside the clock.

## Make it

1. Agency, **Desktop app**. Enter the app ID, for example `com.yourcompany.desktop`, and an email for support. Press **Download the project**.
2. Press **Make an upload key** and copy it.
3. On github.com make a **private** repository and upload the content of the ZIP file, also the folder `.github`.
4. **Settings, Secrets and variables, Actions, New repository secret**: name `UPLOAD_KEY`, value the key.
5. **Actions, Installers, Run workflow**. It builds all three systems. You need no computer of your own.
6. The page Desktop app then shows a Download button for each system. Your clients find it under **My profile, Login and security** and **Mobile app**, and at your address with `/desktop` at the end.

Without GitHub: build it on your own computers as `README.md` in the ZIP says, and upload the files on the same page.

## A new version

Run the workflow again with a higher number. Installed programs fetch it by themselves. The CRM keeps the last three versions. Changes in the CRM itself need no new version.

## Warnings and signatures

Without a signature the program works, but the first start shows a warning.

| System | Without a signature | What a signature costs |
| --- | --- | --- |
| Windows | "Windows protected your PC": More info, then Run anyway | Azure Artifact Signing, Basic plan, 9.99 US dollars a month, only for companies in certain countries and for persons in the USA and Canada. Elsewhere a certificate from a certificate company. |
| Mac | Blocked: System Settings, Privacy and Security, Open Anyway. No updates by itself. | Apple Developer Program, 99 US dollars a year |
| Linux | No warning | Nothing |

Prices are from December 2026. On Windows the warning can stay for some time even with a signature.

## What was tried

The Linux program was built and started, it took calls from a pretend page, and version 1.0.0 updated itself to 1.0.1 from the CRM. The Windows installer was built on Linux (116 MB, without a signature), but nobody has installed it on a Windows computer yet. The GitHub recipe was checked for mistakes with actionlint, but not run. The Mac installer and signing were not tried. Test your first version on one computer of each kind.
