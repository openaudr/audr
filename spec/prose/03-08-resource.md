The REQUIRED `resource` object identifies the consumed model or tool and the
operation performed.

A tool identity has up to three levels. `resource.provider` names the vendor or
platform that executes the tool: `self-hosted` for a tool executed by the host
application or a process it launched, otherwise the operator's slug, which the host
supplies for a remote source. `resource.namespace` names the source within that
provider that defines the tool, such as a toolkit, an action group or an MCP server
configuration key. `resource.name` is the bare tool name, unique within the
namespace.

`resource.provider_request_id` carries the identifier the serving provider assigned
to the operation, such as an Anthropic message id, an OpenAI request id or an
OpenRouter generation id, copied verbatim from the provider's response. It lets a
record be matched to the provider's usage export or invoice line item, so a
difference between metered and invoiced usage can be traced to the operations
behind it. The value is opaque: a consumer compares it for equality and never
parses it. It identifies the provider's operation, not the caller's run, and is
therefore part of `resource` rather than `run`.
