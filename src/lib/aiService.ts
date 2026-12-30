import axios from "axios";

export interface BusinessInsightResponse {
  answer: string;
  sources: Array<{
    document_id: string;
    title: string;
    chunk_index: number;
    similarity: number;
  }>;
}

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
}

function getAiServiceConfig() {
  const serviceUrl = process.env.AI_SERVICE_URL?.trim();
  const serviceToken = process.env.AI_SERVICE_API_KEY?.trim();
  if (!serviceUrl || !serviceToken) {
    throw new Error("AI_SERVICE_URL and AI_SERVICE_API_KEY must be configured");
  }
  return {
    baseUrl: serviceUrl.replace(/\/+$/, ""),
    token: serviceToken,
  };
}

export async function askAiService(
  organizationId: string,
  question: string,
  businessContext: Record<string, unknown>,
  history: ConversationTurn[],
): Promise<BusinessInsightResponse> {
  const { baseUrl, token } = getAiServiceConfig();

  const response = await axios.post<BusinessInsightResponse>(
    `${baseUrl}/v1/organizations/${encodeURIComponent(organizationId)}/ask`,
    {
      question,
      business_context: businessContext,
      history,
    },
    {
      headers: { "X-Internal-Token": token },
      timeout: 120_000,
    },
  );
  return response.data;
}

export async function streamAiService(
  organizationId: string,
  question: string,
  businessContext: Record<string, unknown>,
  history: ConversationTurn[],
): Promise<Response> {
  const { baseUrl, token } = getAiServiceConfig();

  const response = await fetch(
    `${baseUrl}/v1/organizations/${encodeURIComponent(organizationId)}/ask/stream`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Token": token,
      },
      body: JSON.stringify({
        question,
        business_context: businessContext,
        history,
      }),
      signal: AbortSignal.timeout(120_000),
    },
  );

  if (!response.ok || !response.body) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `AI stream service returned HTTP ${response.status}: ${errorText.slice(0, 300)}`,
    );
  }

  return response;
}
