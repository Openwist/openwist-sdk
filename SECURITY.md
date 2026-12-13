# Security policy

Please report security problems privately to **security@openwist.com** and do not open a public issue. Include what you found, how to reproduce it and the version. We acknowledge reports and do not take action against good-faith research.

See also the [responsible disclosure policy](https://openwist.com/security).

The SDKs send your API key only over https (http is accepted for localhost only) and never print it. If you think a key has leaked, revoke it in the [console](https://platform.openwist.com/console/keys).

What the SDK is designed to guarantee: the API key is never sent to another address (redirects are not followed), never printed or written to logs, and stored with owner-only permissions; workflows cannot read or write outside their folder; text from the web or from documents is treated as data and never as instructions.

Report vulnerabilities through GitHub's **Security → Report a vulnerability** as well, if you prefer. Only the latest released version of each package is supported.
