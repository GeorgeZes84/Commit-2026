// LLM adapter. The agent only depends on `complete(messages) -> string`,
// so another provider can be swapped in without touching the agent.

export function openAIChat({ apiKey, model = "gpt-4o-mini", timeoutMs = 8500, fetchImpl = fetch } = {}) {
  if (!apiKey) return null;
  return async function complete(messages, { maxTokens = 350, timeout = timeoutMs } = {}) {
    const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.9,
        max_tokens: maxTokens,
        response_format: { type: "json_object" }
      }),
      signal: AbortSignal.timeout(timeout)
    });
    if (!res.ok) throw Error("LLM HTTP " + res.status);
    const json = await res.json();
    const content = json.choices?.[0]?.message?.content;
    if (!content) throw Error("Empty LLM output");
    return content;
  };
}
