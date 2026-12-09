# n8n Workflow Routing Rule

For any n8n workflow, node, expression, AI agent, credential, or debugging task:

1. Read `skills/n8n-workflow-lifecycle/references/using-n8n-skills.md` and the matching bundled n8n skill before modifying or creating workflows:
   - Lifecycle, validation, sub-workflows, MCP extension: `n8n-workflow-lifecycle`
   - Node config, expressions, Code nodes, loops/pagination: `n8n-nodes-and-expressions`
   - Data Tables and binary file/attachment handling: `n8n-data-and-storage`
   - AI nodes, RAG, memory, and first-class n8n Agents: `n8n-ai-and-agents`
   - Debugging, credentials/security, and error handling: `n8n-credentials-debugging`
2. Never hardcode secrets or raw API tokens into workflow JSON; always bind through n8n credentials.
3. Validate workflows and inspect execution errors before reporting completion.
