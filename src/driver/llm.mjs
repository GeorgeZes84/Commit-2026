// LLM adapter. The agent only depends on `complete(messages) -> string`,
// so another provider can be swapped in without touching the agent.

// gpt-5 and later (and o-series) are reasoning models: they take max_completion_tokens and a
// reasoning effort instead of temperature/max_tokens, and their reasoning counts toward the token limit.
const isReasoning = (model) => /^(gpt-[5-9]|gpt-\d{2}|o\d)/.test(model);

export function openAIChat({ apiKey, model = "gpt-4o-mini", timeoutMs = 8500, effort = "low", fetchImpl = fetch } = {}) {
  if (!apiKey) return null;
  return async function complete(messages, { maxTokens = 350, timeout = timeoutMs } = {}) {
    const limits = isReasoning(model)
      ? { max_completion_tokens: maxTokens * 3 + 1000, reasoning_effort: effort }
      : { temperature: 0.7, max_tokens: maxTokens };
    const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, ...limits, response_format: { type: "json_object" } }),
      signal: AbortSignal.timeout(timeout)
    });
    if (!res.ok) throw Error("LLM HTTP " + res.status);
    const json = await res.json();
    const content = json.choices?.[0]?.message?.content;
    if (!content) throw Error("Empty LLM output");
    return content;
  };
}
