---
name: arcgis-developer
description: Design and build mapping and GIS applications using Esri ArcGIS SDKs (Maps SDK for JavaScript, Python, .NET), ArcGIS Location Services, and secure Esri authentication patterns. Use when scoping ArcGIS app requirements, choosing authentication flows, or integrating official ArcGIS APIs and spatial services. Skip for non-Esri mapping providers.
license: Apache-2.0
---

# Esri ArcGIS Developer Guide

Apply official Esri ArcGIS developer practices grounded in the Apache-2.0 `Esri/esri-developer-agent-skills` toolkit alongside Esri's live ArcGIS Developers documentation and Location Services integrations.

## Upstream Attribution & License

- Official repository: https://github.com/Esri/esri-developer-agent-skills (`Apache-2.0`)
- Enterprise reference: https://github.com/Esri/arcgis-enterprise-mcp-resources (`Apache-2.0`)
- Hosted ArcGIS Location Services are subject to Esri Terms of Use; private ArcGIS Enterprise deployments require tenant-specific portal configuration.

## Core Engineering Practices

1. **Clarify Application Scope First**:
   - Confirm target platform (ArcGIS Maps SDK for JavaScript / Web Components, Python API, .NET, or mobile), basemap/data sources (hosted feature layers vs local GeoJSON), and spatial operations needed (geocoding, routing, enrichment, spatial queries).
2. **Choose the Right Esri Authentication Pattern**:
   - **API Key authentication**: appropriate for public basemaps, geocoding, and routing when scoped with strict referrer/privilege limits and never exposed beyond authorized origins.
   - **User authentication (OAuth 2.0 / PKCE)**: required when accessing private ArcGIS Online or ArcGIS Enterprise items, editing feature services, or consuming org-scoped credits.
   - **App authentication (OAuth 2.0 client credentials)**: server-side backend jobs only; never embed client secrets in browser or desktop client bundles.
3. **Ground API Usage in Live Docs**:
   - Verify current component/module names, layer constructors, and service parameters against the connected `arcgis-developers` documentation tools before writing code.
