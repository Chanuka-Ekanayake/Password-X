# Security policy

AutoPassword stores passwords, so security reports matter to us.

## Reporting a problem

Please don't open a public issue, discussion or pull request for a security problem.

Report it privately through **Security > Report a vulnerability** on this repository. If that isn't available to you, contact the owner, @Chanuka-Ekanayake, directly on GitHub and ask for a private channel.

Please include what you found, how to reproduce it, and which version you used. Leave out real credentials.

You'll get an answer within a week. Once a fix is ready, it's released before the problem is described publicly.

## Supported versions

Only the latest release gets security fixes.

## What AutoPassword does and doesn't protect against

AutoPassword is a convenience tool for development and test logins. Saved passwords are stored unencrypted in the browser's extension storage, on your own machine. Anyone with access to your browser profile can read them. Don't save production or personal passwords in it.
