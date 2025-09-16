import { exec } from "child_process";
import { GoogleGenerativeAI } from "@google/generative-ai";
import fs from "fs-extra";
import path from "path";


export const getRelevantSnippet = (content, issue, maxLines = 50) => {
  const lines = content.split("\n");

  if (issue.includes("TODO")) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes("TODO")) {
        const start = Math.max(0, i - 10);
        const end = Math.min(lines.length, i + 10);
        return {
          snippet: lines.slice(start, end).join("\n"),
          lineRange: `${start + 1}-${end + 1}`,
          contextType: "around_todo",
        };
      }
    }
  }

  if (issue.includes("eval()")) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes("eval(")) {
        const start = Math.max(0, i - 5);
        const end = Math.min(lines.length, i + 5);
        return {
          snippet: lines.slice(start, end).join("\n"),
          lineRange: `${start + 1}-${end + 1}`,
          contextType: "around_eval",
        };
      }
    }
  }

  if (lines.length > maxLines) {
    const head = lines.slice(0, Math.floor(maxLines / 2));
    const tail = lines.slice(-Math.floor(maxLines / 2));
    return {
      snippet:
        head.join("\n") +
        "\n\n// ... [middle content omitted] ...\n\n" +
        tail.join("\n"),
      lineRange: `1-${head.length}, ${lines.length - tail.length + 1}-${
        lines.length
      }`,
      contextType: "head_and_tail",
    };
  }

  return {
    snippet: content,
    lineRange: `1-${lines.length}`,
    contextType: "full_file",
  };
};

export const chunkContent = (content, maxChunkSize = 4000) => {
  if (content.length <= maxChunkSize) {
    return [{ chunk: content, index: 1, total: 1 }];
  }

  const chunks = [];
  const lines = content.split("\n");
  let currentChunk = "";
  let chunkIndex = 1;

  for (const line of lines) {
    if (
      (currentChunk + line + "\n").length > maxChunkSize &&
      currentChunk.length > 0
    ) {
      chunks.push({
        chunk: currentChunk.trim(),
        index: chunkIndex,
        total: 0,
      });
      currentChunk = line + "\n";
      chunkIndex++;
    } else {
      currentChunk += line + "\n";
    }
  }

  if (currentChunk.trim()) {
    chunks.push({
      chunk: currentChunk.trim(),
      index: chunkIndex,
      total: 0,
    });
  }

  chunks.forEach((chunk) => (chunk.total = chunks.length));

  return chunks;
};

const createFixPrompt = (promptReady, options = {}) => {
  const {
    task = "fix_code_issues",
    repoPath,
    promptStrategy,
    totalIssues,
  } = options;

  let prompt = `You are an expert code reviewer and fixer. Please analyze the following code issues and provide SPECIFIC, ACTIONABLE fixes.

Repository: ${repoPath || "Unknown"}
Strategy: ${promptStrategy || "smart"}
Total Issues Found: ${totalIssues || promptReady.length}

IMPORTANT: For each issue, provide concrete fixes in this JSON format:
{
  "fixes": [
    {
      "file": "exact_file_path",
      "issue": "issue_description",
      "explanation": "brief explanation of the problem",
      "fix": "exact_code_to_add_or_replace",
      "lineNumber": "specific_line_number_or_insert_instruction",
      "recommendation": "additional advice"
    }
  ]
}

SPECIFIC RULES:
1. For package.json missing description: provide the EXACT description text to add
2. For TODO comments: provide the EXACT code to replace the TODO line
3. For eval() security: provide the EXACT safe alternative code
4. For console.log issues: specify "remove" as the fix
5. For security reviews (like package-lock.json): explain but don't provide file changes

Issues to fix:

`;

  promptReady.forEach((item, index) => {
    prompt += `\n--- ISSUE ${index + 1} ---\n`;
    prompt += `File: ${item.fileName}\n`;
    prompt += `Issue: ${item.issue}\n`;

    if (item.content.strategy === "smart_snippet") {
      prompt += `Code Context (lines ${item.content.lineRange}):\n`;
      prompt += `\`\`\`\n${item.content.snippet}\n\`\`\`\n`;
    } else if (item.content.strategy === "full") {
      prompt += `Full File Content:\n`;
      prompt += `\`\`\`\n${item.content.content}\n\`\`\`\n`;
    } else if (item.content.strategy === "summary") {
      prompt += `File Preview:\n`;
      prompt += `\`\`\`\n${item.content.preview}\n\`\`\`\n`;
      prompt += `Total lines: ${item.content.totalLines}, File type: ${item.content.fileType}\n`;
    } else if (item.content.strategy === "chunked") {
      prompt += `File Content (chunked due to size):\n`;
      item.content.chunks.forEach((chunk) => {
        prompt += `--- Chunk ${chunk.index}/${chunk.total} ---\n`;
        prompt += `\`\`\`\n${chunk.chunk}\n\`\`\`\n`;
      });
    }

    prompt += `\n`;
  });

  prompt += `\nPlease provide fixes in the following JSON format:
{
  "fixes": [
    {
      "file": "filename",
      "issue": "issue description",
      "explanation": "what the problem is",
      "fix": "exact code to replace or add",
      "lineNumber": "line number if applicable",
      "recommendation": "additional advice"
    }
  ],
  "summary": "overall summary of changes made"
}`;

  return prompt;
};

export const getAiResponse = async (promptReady, options = {}) => {
  const apiKey = process.env.GOOGLE_API_KEY;

  if (!apiKey) {
    throw new Error(
      "AI service configuration error: GOOGLE_API_KEY is missing in environment variables"
    );
  }

  try {
    console.log("Initializing Google GenAI...");
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

    const prompt = createFixPrompt(promptReady, options);
    console.log(`Sending prompt to AI (${prompt.length} characters)...`);

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const text = response.text();

    console.log("AI response received successfully");

    try {
      const jsonResponse = JSON.parse(text);
      return {
        success: true,
        type: "structured",
        data: jsonResponse,
        rawText: text,
      };
    } catch (parseError) {
      console.log("AI returned non-JSON response, using as text");
      return {
        success: true,
        type: "text",
        data: text,
        parseError: parseError.message,
      };
    }
  } catch (error) {
    console.error("AI service error:", error);

    if (
      error.message?.includes("API_KEY") ||
      error.message?.includes("Invalid API key")
    ) {
      throw new Error("AI service configuration error: Invalid API key");
    } else if (error.message?.includes("quota")) {
      throw new Error("AI service quota exceeded: Please try again later");
    } else if (
      error.message?.includes("network") ||
      error.code === "ENOTFOUND"
    ) {
      throw new Error("AI service network error: Check internet connection");
    } else {
      throw new Error(`AI service error: ${error.message}`);
    }
  }
};