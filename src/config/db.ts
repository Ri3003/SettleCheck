import "dotenv/config";
import mysql from "mysql2/promise";

const {
  NODE_ENV,
  DB_HOST,
  DB_PORT,
  DB_USER,
  DB_PASSWORD,
  DB_NAME,
  DATABASE_POOL_MAX,
  DB_ALLOW_PUBLIC_KEY_RETRIEVAL,
} = process.env;

if (!DB_HOST || !DB_USER || !DB_PASSWORD || !DB_NAME) {
  throw new Error("Missing database environment variables");
}

function developmentPublicKeyRetrieval(): boolean {
  if (DB_ALLOW_PUBLIC_KEY_RETRIEVAL === undefined || DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "false") {
    return false;
  }

  if (DB_ALLOW_PUBLIC_KEY_RETRIEVAL !== "true") {
    throw new Error("DB_ALLOW_PUBLIC_KEY_RETRIEVAL must be true or false");
  }

  if (NODE_ENV !== "development") {
    throw new Error(
      "DB_ALLOW_PUBLIC_KEY_RETRIEVAL is allowed only when NODE_ENV=development; use TLS or a pinned server key otherwise",
    );
  }

  return true;
}

export const pool = mysql.createPool({
  host: DB_HOST,
  port: Number(DB_PORT ?? 3306),
  user: DB_USER,
  password: DB_PASSWORD,
  database: DB_NAME,
  connectionLimit: Number(DATABASE_POOL_MAX ?? 10),
  supportBigNumbers: true,
  bigNumberStrings: true,
  allowPublicKeyRetrieval: developmentPublicKeyRetrieval(),
});
