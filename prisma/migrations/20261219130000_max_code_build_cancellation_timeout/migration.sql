ALTER TYPE "max_backend"."ProjectBuildStatus" ADD VALUE IF NOT EXISTS 'CANCEL_REQUESTED';
ALTER TYPE "max_backend"."ProjectBuildStatus" ADD VALUE IF NOT EXISTS 'TIMED_OUT';
