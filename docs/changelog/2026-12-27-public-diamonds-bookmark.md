# Public Diamonds bookmark

World Hub added a public explanation at `/diamonds` in #4969. The Arena bookmark
suite still expected that address to return 404. It now checks the direct 200,
canonical address, visible no-cash-value explanation and terms link, and rejects
links or embeds for the retired Arena. The six retired pages and five aliases,
including `/hub/diamonds`, must still return 404.
