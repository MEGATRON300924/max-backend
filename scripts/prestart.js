const { spawnSync } = require("node:child_process");
const { PrismaClient } = require("@prisma/client");

const PREVIOUS_MIGRATION = "20261212110000_school_assignments_submissions";
const DUPLICATE_MIGRATION = "20261212120000_school_assignments_submissions";

function runPrisma(args) {
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  const result = spawnSync(command, ["prisma", ...args], {
    env: process.env,
    stdio: "inherit"
  });

  if (result.error) {
    throw new Error(`Could not start Prisma ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Prisma ${args.join(" ")} exited with status ${result.status ?? 1}`);
  }
}

async function recoverDuplicateAssignmentsMigration() {
  const prisma = new PrismaClient();

  try {
    const migrationTable = await prisma.$queryRaw`
      SELECT to_regclass('public."_prisma_migrations"') IS NOT NULL AS exists
    `;
    if (!migrationTable[0]?.exists) return;

    const [state] = await prisma.$queryRaw`
      SELECT
        EXISTS (
          SELECT 1
          FROM public."_prisma_migrations"
          WHERE migration_name = ${PREVIOUS_MIGRATION}
            AND finished_at IS NOT NULL
            AND rolled_back_at IS NULL
        ) AS previous_migration_applied,
        EXISTS (
          SELECT 1
          FROM public."_prisma_migrations"
          WHERE migration_name = ${DUPLICATE_MIGRATION}
            AND finished_at IS NULL
            AND rolled_back_at IS NULL
        ) AS duplicate_migration_failed,
        (
          SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder)
          FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
          JOIN pg_enum e ON e.enumtypid = t.oid
          WHERE n.nspname = 'max_backend'
            AND t.typname = 'SchoolAssignmentStatus'
        ) AS assignment_status_values,
        (
          SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder)
          FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
          JOIN pg_enum e ON e.enumtypid = t.oid
          WHERE n.nspname = 'max_backend'
            AND t.typname = 'SchoolSubmissionStatus'
        ) AS submission_status_values,
        to_regclass('max_backend.school_assignments') IS NOT NULL AS assignments_table_exists,
        to_regclass('max_backend.school_submissions') IS NOT NULL AS submissions_table_exists
    `;

    if (!state?.duplicate_migration_failed) return;

    const assignmentValues = (state.assignment_status_values || []).join(",");
    const submissionValues = (state.submission_status_values || []).join(",");
    const schemaIsComplete =
      state.previous_migration_applied === true &&
      assignmentValues === "DRAFT,PUBLISHED,ARCHIVED" &&
      submissionValues === "DRAFT,SUBMITTED,RETURNED,GRADED" &&
      state.assignments_table_exists === true &&
      state.submissions_table_exists === true;

    if (!schemaIsComplete) {
      throw new Error(
        "The duplicate school assignments migration is failed, but the earlier migration and expected schema are not fully verified. Refusing automatic migration recovery."
      );
    }

    console.log(
      `MAX Backend: verified ${PREVIOUS_MIGRATION} completed and its schema exists; resolving the duplicate migration as rolled back.`
    );
  } finally {
    await prisma.$disconnect();
  }

  runPrisma(["migrate", "resolve", "--rolled-back", DUPLICATE_MIGRATION]);
}

async function main() {
  await recoverDuplicateAssignmentsMigration();
  runPrisma(["migrate", "deploy"]);
}

main().catch((error) => {
  console.error("MAX Backend migration prestart failed:", error.message);
  process.exit(1);
});
