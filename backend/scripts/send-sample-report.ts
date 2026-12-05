// One-off manual test of a scheduled report, through the same handler,
// workbook builder and bk_report_share_ template ReportSchedulerService uses,
// without waiting for the 15-minute cron.
//
//   npx ts-node scripts/send-sample-report.ts                         Overdue & Alerts → ADMIN_WHATSAPP_NUMBERS
//   npx ts-node scripts/send-sample-report.ts "Outstanding Stock Report" 9876543210
//   npx ts-node scripts/send-sample-report.ts "Outstanding Stock Report" --out /tmp/stock.xlsx
//
// --out writes the workbook to a local file and sends nothing (reads only).
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { SchedulerRegistry } from "@nestjs/schedule";
import { AppModule } from "../src/app.module";
import { ReportsService } from "../src/reports/reports.service";
import { StorageService } from "../src/common/storage/storage.service";
import { WhatsAppService } from "../src/whatsapp/whatsapp.service";
import { XLSX_MIME_TYPE } from "../src/reports/report-workbook";
import { buildScheduledWorkbook, loadReportData } from "../src/reports/report-scheduler.service";
import { WhatsAppMessageKind } from "../src/generated/prisma/client";

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const outFile = outIndex >= 0 ? args[outIndex + 1] : undefined;
  if (outIndex >= 0 && !outFile) throw new Error("--out needs a file path");
  const positional =
    outIndex >= 0 ? args.filter((_, i) => i !== outIndex && i !== outIndex + 1) : args;
  const reportName = positional[0] ?? "Overdue & Alerts Report";
  const toArg = positional[1];

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });
  // Booting AppModule registers the 15-minute job cron. A manual run must never
  // fire the overdue / ops / scheduled-report jobs, so stop every cron at once.
  app
    .get(SchedulerRegistry)
    .getCronJobs()
    .forEach((job) => void job.stop());

  try {
    const reportsService = app.get(ReportsService);
    const reportData = loadReportData(reportName, reportsService);
    if (!reportData) throw new Error(`No report handler named "${reportName}"`);
    const workbook = await buildScheduledWorkbook(reportName, await reportData);

    if (outFile) {
      writeFileSync(outFile, workbook);
      console.log(`Wrote "${reportName}" to ${outFile} (${workbook.length} bytes). Nothing sent.`);
      return;
    }

    const config = app.get(ConfigService);
    const recipients = toArg
      ? [toArg.trim()]
      : [
          ...new Set(
            (config.get<string>("ADMIN_WHATSAPP_NUMBERS") ?? "")
              .split(",")
              .map((n) => n.trim())
              .filter(Boolean),
          ),
        ];
    if (recipients.length === 0) {
      console.error("No number given and ADMIN_WHATSAPP_NUMBERS is unset — nothing to send to.");
      return;
    }

    const storage = app.get(StorageService);
    const whatsapp = app.get(WhatsAppService);
    const key = await storage.uploadBuffer(workbook, XLSX_MIME_TYPE, "documents");
    const url = await storage.resolveUrl(key.replace(/^\/uploads\//, ""));
    const now = new Date();
    const label = reportName.replace(/\s*Report$/i, "").trim();
    const filename = `${label.replace(/[^A-Za-z0-9]+/g, "-")}-SAMPLE-${now.toISOString().slice(0, 10)}.xlsx`;

    console.log(`Sending sample "${reportName}" to: ${recipients.join(", ")}`);
    for (const destination of recipients) {
      const result = await whatsapp.sendTemplate({
        campaignName: "bk_report_share_",
        destination,
        recipientName: "Admin",
        templateParams: [
          "Admin",
          `${label} (SAMPLE)`,
          "One-off",
          now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
          "Manual",
        ],
        media: { url, filename },
        kind: WhatsAppMessageKind.REPORT,
        relatedType: "ScheduledReport",
        relatedId: "manual-test",
      });
      console.log(
        `  ${destination} -> ${result.status}${result.errorMessage ? ` (${result.errorMessage})` : ""}`,
      );
    }
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
