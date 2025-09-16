import fs from "fs-extra";
import axios from "axios";
import path from "path";
import { GoogleGenerativeAI } from "@google/generative-ai";
import dotenv from "dotenv";
dotenv.config();


const cleanAIResponse = (response) => {
  let cleaned = response.trim();
  
  // Remove code blocks if present
  if (cleaned.includes('```')) {
    const codeBlockRegex = /```[\w]*\n?([\s\S]*?)\n?```/;
    const match = cleaned.match(codeBlockRegex);
    if (match) {
      cleaned = match[1];
    }
  }
  
  // Remove common AI response prefixes
  const prefixes = [
    'Here is the fixed content:',
    'Fixed content:',
    'FIXED CONTENT:',
    'The corrected file content is:',
    'Here\'s the corrected version:'
  ];
  
  for (const prefix of prefixes) {
    if (cleaned.toLowerCase().startsWith(prefix.toLowerCase())) {
      cleaned = cleaned.substring(prefix.length).trim();
    }
  }
  
  return cleaned;
};

export const fixRepo = async (req, res) => {
  const { repoPath, maxFileSize = 1024 * 200 } = req.body; 

  // Input validation
  if (!repoPath) {
    return res.status(400).json({ message: "Repository path is required" });
  }

  console.log(` AI Fix request for: ${repoPath}`);

  try {
    
    const scanResponse = await axios.post(`${process.env.API_URI}/scan`, { repoPath });
    const { issues, totalFiles } = scanResponse.data;

    if (issues.length === 0) {
      return res.json({
        message: "No issues found to fix",
        repoPath,
        totalFiles,
        fixResults: {
          appliedFixes: [],
          failedFixes: [],
          skippedFiles: [],
          summary: { totalIssues: 0, successful: 0, failed: 0, skipped: 0, successRate: "100%" }
        }
      });
    }

    console.log(` Found ${issues.length} issues to fix`);


    if (!process.env.GOOGLE_AI_API_KEY) {
      throw new Error("GOOGLE_AI_API_KEY not found in environment variables");
    }

    const genAI = new GoogleGenerativeAI(process.env.GOOGLE_AI_API_KEY);
    

    const modelNames = ["gemini-1.5-flash", "gemini-1.5-pro", "gemini-pro"];
    let model = null;
    
    for (const modelName of modelNames) {
      try {
        model = genAI.getGenerativeModel({ model: modelName });
        console.log(`Using AI model: ${modelName}`);
        break;
      } catch (modelError) {
        console.warn(` Model ${modelName} not available, trying next...`);
      }
    }
    
    if (!model) {
      throw new Error("No available AI models found");
    }

  
    const appliedFixes = [];
    const failedFixes = [];
    const skippedFiles = [];

    for (let i = 0; i < issues.length; i++) {
      const issue = issues[i];
      const filePath = issue.file;
      const fileName = path.basename(filePath);

      console.log(`\n Processing ${i + 1}/${issues.length}: ${fileName}`);
      console.log(`🔧 Issue: ${issue.issue}`);

      try {
        // Check if file exists
        if (!(await fs.pathExists(filePath))) {
          console.warn(` File not found: ${filePath}`);
          failedFixes.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            status: "file_not_found",
            reason: "File does not exist in repository"
          });
          continue;
        }


        const fileStats = await fs.stat(filePath);
        if (fileStats.size > maxFileSize) {
          console.warn(`  Skipping large file (${Math.round(fileStats.size/1024)}KB): ${fileName}`);
          skippedFiles.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            reason: `File too large (${Math.round(fileStats.size/1024)}KB > ${Math.round(maxFileSize/1024)}KB)`
          });
          continue;
        }

        
        const fileExt = path.extname(filePath).toLowerCase();
        const binaryExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.pdf', '.zip', '.exe', '.dll', '.ico', '.svg'];
        if (binaryExtensions.includes(fileExt)) {
          console.log(`⏭ Skipping binary file: ${fileName}`);
          skippedFiles.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            reason: "Binary file - cannot be processed"
          });
          continue;
        }

      
        if (fileName === 'package-lock.json' || fileName === 'yarn.lock' || fileName === 'pnpm-lock.yaml' ||
            fileName === 'composer.lock' || fileName === 'Pipfile.lock' || fileName === 'poetry.lock') {
          console.log(`⏭ Skipping lock file: ${fileName} (auto-generated, should not be manually modified)`);
          skippedFiles.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            reason: "Lock file - auto-generated and should not be manually modified"
          });
          continue;
        }

        
        const skipPatterns = [
          /node_modules/,
          /\.git/,
          /dist/,
          /build/,
          /coverage/,
          /\.next/,
          /\.nuxt/
        ];
        
        if (skipPatterns.some(pattern => pattern.test(filePath))) {
          console.log(`⏭ Skipping auto-generated/dependency file: ${fileName}`);
          skippedFiles.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            reason: "Auto-generated or dependency file"
          });
          continue;
        }


        const originalContent = await fs.readFile(filePath, 'utf-8');
        console.log(` Read ${originalContent.length} characters from ${fileName}`);

        
        const prompt = `You are an expert code fixer. Fix the following issue and return ONLY the complete corrected file content.

**IMPORTANT: Your response must contain ONLY the fixed file content. No explanations, no markdown formatting, no code blocks, no extra text.**

File: ${fileName}
Issue: ${issue.issue}
File Extension: ${fileExt}

Instructions based on issue type:
- For JSON files: Ensure valid JSON syntax with proper commas and formatting
- For package.json missing fields: Add the missing field in correct location 
- For TODO comments: Replace with proper implementation or remove
- For security issues: Replace sensitive values with "REMOVED_FOR_SECURITY"
- For hardcoded secrets: Mask with secure placeholder values

Original Content:
${originalContent}

FIXED CONTENT:`;


        console.log(` Sending to AI for fixing... (${originalContent.length} chars)`);
        let fixedContent;
        let attempt = 0;
        const maxAttempts = 3;

        while (attempt < maxAttempts) {
          try {
            const result = await model.generateContent(prompt);
            const response = await result.response;
            fixedContent = response.text().trim();
            
          
            fixedContent = cleanAIResponse(fixedContent);
            break;
          } catch (aiError) {
            attempt++;
            console.warn(`  AI attempt ${attempt} failed: ${aiError.message}`);
            if (attempt >= maxAttempts) {
              throw aiError;
            }

            await new Promise(resolve => setTimeout(resolve, 1000));
          }
        }


        let isValid = true;
        let validationError = null;

        
        if (fileExt === '.json') {
          try {
            JSON.parse(fixedContent);
            console.log(" Generated JSON is valid");
          } catch (jsonError) {
            isValid = false;
            validationError = `Invalid JSON generated: ${jsonError.message}`;
            console.error(` AI generated invalid JSON: ${jsonError.message}`);
          }
        }

        
        if (fixedContent === originalContent) {
          console.log("ℹ No changes made by AI");
          failedFixes.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            status: "no_changes",
            reason: "AI determined no changes were needed"
          });
          continue;
        }

        if (isValid) {

          const backupPath = `${filePath}.backup_${Date.now()}`;
          await fs.copyFile(filePath, backupPath);
          console.log(`💾 Created backup: ${path.basename(backupPath)}`);


          await fs.writeFile(filePath, fixedContent, 'utf-8');

          appliedFixes.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            status: "fixed_by_ai",
            explanation: `Successfully fixed: ${issue.issue}`,
            backupCreated: backupPath,
            changes: {
              originalSize: originalContent.length,
              fixedSize: fixedContent.length,
              sizeDifference: fixedContent.length - originalContent.length
            }
          });

          console.log(`Successfully fixed ${fileName}`);
          console.log(`Size change: ${originalContent.length} → ${fixedContent.length} chars`);
        } else {
          failedFixes.push({
            file: filePath,
            fileName,
            issue: issue.issue,
            status: "validation_failed",
            reason: validationError
          });
        }

      } catch (error) {
        console.error(`Error processing ${fileName}:`, error.message);
        failedFixes.push({
          file: filePath,
          fileName,
          issue: issue.issue,
          status: "processing_error",
          reason: error.message
        });
      }
    }

    const summary = {
      totalIssues: issues.length,
      successful: appliedFixes.length,
      failed: failedFixes.length,
      skipped: skippedFiles.length,
      successRate: `${Math.round((appliedFixes.length / issues.length) * 100)}%`
    }

    console.log("\nFixing Summary:");
    console.log(`Successful: ${summary.successful}`);
    console.log(` Failed: ${summary.failed}`);
    console.log(`  Skipped: ${summary.skipped}`);
    console.log(`Success Rate: ${summary.successRate}`);

    
    res.status(200).json({
      message: "AI fixing completed successfully",
      repoPath,
      totalFiles,
      issuesFound: issues.length,
      fixResults: {
        appliedFixes,
        failedFixes,
        skippedFiles,
        summary
      },
      recommendations: summary.failed > 0 ? 
        "Some fixes failed. Review the failed fixes and consider manual intervention." :
        "All fixable issues have been resolved! 🎉"
    });

  } catch (error) {
    console.error("Fix processing error:", error);

    if (error.message?.includes("GOOGLE_AI_API_KEY")) {
      return res.status(500).json({
        message: "AI service configuration error",
        error: "Google AI API key is missing or invalid",
        repoPath,
        solution: "Please set GOOGLE_AI_API_KEY in your .env file"
      });
    }

    if (error.message?.includes("quota") || error.message?.includes("rate limit")) {
      return res.status(429).json({
        message: "AI service rate limit exceeded",
        error: error.message,
        repoPath,
        solution: "Please try again in a few minutes"
      });
    }

    res.status(500).json({
      message: "Error processing fixes",
      error: error.message,
      repoPath
    });
  }
};