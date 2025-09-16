import fs from "fs-extra";
import { glob } from "glob";
import path from "path";

export const scanRepo = async (req, res) => {
  try {
    const { repoPath } = req.body;

    if (!repoPath) {
      return res.status(400).json({ message: "Repository path is required" });
    }

    console.log("Security scan started for:", repoPath);

    const pathExists = await fs.pathExists(repoPath);
    if (!pathExists) {
      return res.status(400).json({ message: "Repository path does not exist" });
    }

    // Scan for files
    const files = await glob("**/*.*", { 
      cwd: repoPath, 
      absolute: true, 
      ignore: ["node_modules/**", "dist/**", "build/**", ".git/**"],
      maxDepth: 10,
      nodir: true
    });

    console.log(`Found ${files.length} files`);

    const issues = [];
    let filesScanned = 0;

    for (const file of files) {
      try {
        const ext = path.extname(file).toLowerCase();
        
        if (!['.js', '.ts', '.jsx', '.tsx', '.py', '.java'].includes(ext)) continue;
        
        const stats = await fs.stat(file);
        if (stats.size > 1024 * 200) continue;

        const content = await fs.readFile(file, "utf-8");
        filesScanned++;

        
        const evalMatches = content.match(/(?:^|[^\/\*\s]).*eval\s*\(/gm);
        if (evalMatches && 
            !content.includes('ast.literal_eval') && 
            !content.includes('status(400)') &&
            !evalMatches.every(match => match.trim().startsWith('//'))) {
          issues.push({
            file: file,
            fileName: path.basename(file),
            severity: "CRITICAL",
            issue: "🚨 eval() usage detected",
            type: "UNSAFE_EVAL"
          });
        }

       
        if (content.match(/(?:password|apikey|secret)\s*[:=]\s*["'][^"']{8,}["']/i) && 
            !content.includes('REMOVED_FOR_SECURITY') && 
            !content.includes('YOUR_API_KEY') &&
            !content.includes('PLACEHOLDER')) {
          issues.push({
            file: file,
            fileName: path.basename(file),
            severity: "CRITICAL",
            issue: "🚨 Hardcoded credentials found",
            type: "HARDCODED_SECRET"
          });
        }

        if (content.match(/(?:SELECT|INSERT|UPDATE|DELETE).*["']\s*\+/gi)) {
          issues.push({
            file: file,
            fileName: path.basename(file),
            severity: "HIGH",
            issue: " SQL injection risk",
            type: "SQL_INJECTION"
          });
        }

      } catch (fileErr) {
        console.error(`Error scanning ${file}:`, fileErr.message);
      }
    }

    const summary = {
      critical: issues.filter(i => i.severity === 'CRITICAL').length,
      high: issues.filter(i => i.severity === 'HIGH').length,
      medium: issues.filter(i => i.severity === 'MEDIUM').length,
      total: issues.length
    };

    console.log(`Scan complete: ${issues.length} issues found`);

    res.json({
      message: "Security scan completed",
      repoPath,
      totalFiles: files.length,
      filesScanned,
      summary: {
        ...summary,
        riskLevel: summary.critical > 0 ? "HIGH_RISK" : 
                   summary.high > 0 ? "MEDIUM_RISK" : "LOW_RISK"
      },
      issues,
      recommendations: summary.total === 0 ? 
        [" No security issues found"] : 
        [" Address security vulnerabilities", " Review code security practices"]
    });

  } catch (err) {
    console.error("Scan error:", err);
    res.status(500).json({ 
      message: "Error during scan", 
      error: err.message
    });
  }
};