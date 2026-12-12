---
name: carto-spatial-analytics
description: Design cloud-native spatial SQL queries, H3/Quadbin spatial index aggregations, CARTO Workflows, Builder maps, and site-selection or hotspot analyses using CARTO’s official MIT agent-skills patterns. Use when running geospatial analytics against BigQuery, Snowflake, Databricks, or PostgreSQL through CARTO. Skip for local desktop GIS file editing.
license: MIT
---

# CARTO Cloud-Native Spatial Analytics

Follow CARTO's official MIT-licensed agent-skills guidance (`https://github.com/CartoDB/agent-skills`) when exploring cloud data warehouses, building spatial SQL models, or creating CARTO Workflows and Builder maps.

## Upstream Attribution & License

- Official skills repository: https://github.com/CartoDB/agent-skills (`MIT`)
- Cloud platform access follows CARTO Terms of Service and connects to `https://<region>.api.carto.com/mcp/<account_id>`.

## Core Spatial Best Practices

1. **Match Warehouse SQL Dialect**:
   - Confirm the active connection's engine (BigQuery, Snowflake, Databricks, Redshift, or PostgreSQL/PostGIS) before writing spatial functions (`ST_*`, `H3_*`, `QUADBIN_*`).
2. **Prefer Spatial Indexes for Large-Scale Aggregation**:
   - Use H3 or Quadbin cells for nationwide heatmaps, trade-area scoring, and hotspot statistics (Getis-Ord Gi*) to avoid expensive raw polygon-to-polygon joins.
3. **Preview Before Materializing**:
   - Inspect schemas, SRID (WGS84 / EPSG:4326), and row counts before generating tilesets or running multi-node CARTO Workflows.
