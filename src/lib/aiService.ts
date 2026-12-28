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

/**
 * Send only backend-approved business facts to the private Python service.
 * The browser never receives the internal service token.
 */
export async function askAiService(
  organizationId: string,
  question: string,
  businessContext: Record<string, unknown>,
  history: ConversationTurn[],
): Promise<BusinessInsightResponse> {
  const serviceUrl = process.env.AI_SERVICE_URL?.trim();
  const serviceToken = process.env.AI_SERVICE_API_KEY?.trim();
  if (!serviceUrl || !serviceToken) {
    throw new Error("AI_SERVICE_URL and AI_SERVICE_API_KEY must be configured");
  }

  const response = await axios.post<BusinessInsightResponse>(
    `${serviceUrl.replace(/\/+$/, "")}/v1/organizations/${encodeURIComponent(organizationId)}/ask`,
    {
      question,
      business_context: businessContext,
      history,
    },
    {
      headers: { "X-Internal-Token": serviceToken },
      timeout: 120_000,
    },
  );
  return response.data;
}
