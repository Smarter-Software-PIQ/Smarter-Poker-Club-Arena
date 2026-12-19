# The last shared-IP flags raised on our own proxy are dismissed (2026-12-18)

#13678 fixed the engine that recorded every player as one address, and its migration dismissed the flags filed on that
address. The engine kept filing them until the cutover that serves the fix. This clears that gap with the same rule: only a
flag whose every recorded address is the proxy's own.
