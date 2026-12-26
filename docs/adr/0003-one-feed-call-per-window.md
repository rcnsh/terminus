# Limit each feed key across data centres

A cache in each Cloudflare data centre multiplies calls as traffic
spreads. One Durable Object per stop or service admits one request per
window across all centres (1c2c9047). If the gate is unreachable, local
limits still apply so the gate cannot take answers down with it.
Both NUS and LTA use this [path](../internals/feeds.md).

[Feed limits](../operations/feed-limits.md) prohibit excessive calls.
We rejected a fixed ceiling of “no more than the last release”. It
would stop Today following the card when a rider moves. A change driven
by a person or a changed place may cost more if bounded and measured.
Refreshing Today can cost one arrivals call per later class
([ADR 0033](0033-card-asked-with-the-place-known-now.md)).
