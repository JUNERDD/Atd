---
name: neo4j-drivers
description: 'Official Neo4j v6 driver patterns for Python, JavaScript/TypeScript, Java, Go, .NET, and Spring Data Neo4j (SDN).'
---

# Neo4j Official Drivers & Spring Data

Use this skill whenever writing application code that connects to Neo4j with an official v6 driver or Spring Data Neo4j.

## Universal Driver Invariants

1. **One driver instance per application lifecycle** — reuse a single `Driver` singleton across requests to preserve the connection pool and routing table; close it only on shutdown.
2. **Always parameterize Cypher queries** — never interpolate user values into query strings (prevents injection and preserves query plan caching).
3. **Prefer `executeQuery` / `execute_query` / `ExecuteQuery` for single-statement work** and explicit routing (`READ` vs `WRITE`) for cluster read scaling.
4. **Always specify the target `database`** explicitly in multi-database or Aura deployments.

Read the language-specific guide in `references/` before writing driver code.

## Consolidated Reference Guides

- [`references/driver-python.md`](references/driver-python.md) — Neo4j Python Driver v6 (async, execute_query, transactions, types)
- [`references/driver-javascript.md`](references/driver-javascript.md) — Neo4j JavaScript/TypeScript Driver v6 (executeQuery, browser, types)
- [`references/driver-java.md`](references/driver-java.md) — Neo4j Java Driver v6 (Maven/Gradle, executableQuery, async/reactive)
- [`references/driver-go.md`](references/driver-go.md) — Neo4j Go Driver v6 (ExecuteQuery, managed/explicit transactions, repo pattern)
- [`references/driver-dotnet.md`](references/driver-dotnet.md) — Neo4j .NET Driver v6 (IDriver DI singleton, ExecutableQuery, object mapping)
- [`references/spring-data.md`](references/spring-data.md) — Spring Data Neo4j (SDN 7.x/8.x) and Spring AI integration

---

_Source: Official upstream skills from [neo4j/agent-skills](https://github.com/neo4j/agent-skills), licensed under MIT._
