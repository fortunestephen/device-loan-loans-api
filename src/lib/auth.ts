import { createRemoteJWKSet, jwtVerify, JWTVerifyGetKey } from "jose";
import { config } from "./config.js";
import { AppError, Role, User } from "./types.js";

let keys: JWTVerifyGetKey | undefined;

/** Auth0 publishes its public signing keys at /.well-known/jwks.json. jose caches them. */
function auth0Keys(): JWTVerifyGetKey {
  keys ??= createRemoteJWKSet(new URL(`https://${config.auth0Domain()}/.well-known/jwks.json`));
  return keys;
}

export interface VerifyOptions {
  issuer: string;
  audience: string;
  getKey: JWTVerifyGetKey;
  rolesClaim: string;
  emailClaim: string;
}

function defaultOptions(): VerifyOptions {
  return {
    issuer: `https://${config.auth0Domain()}/`,
    audience: config.auth0Audience(),
    getKey: auth0Keys(),
    rolesClaim: config.rolesClaim(),
    emailClaim: config.emailClaim(),
  };
}

/**
 * Checks the bearer token from the Authorization header and returns the user.
 * Throws 401 if there is no token or it is not valid (bad signature, expired,
 * wrong issuer or wrong audience).
 */
export async function authenticate(authHeader: string | null, options: VerifyOptions = defaultOptions()): Promise<User> {
  const match = /^Bearer (.+)$/i.exec(authHeader ?? "");
  if (!match) throw new AppError(401, "Sign in required");

  try {
    const { payload } = await jwtVerify(match[1], options.getKey, {
      issuer: options.issuer,
      audience: options.audience,
    });
    const roles = (payload[options.rolesClaim] as string[] | undefined) ?? [];
    return {
      id: String(payload.sub),
      email: String(payload[options.emailClaim] ?? ""),
      roles: roles.filter((r): r is Role => r === "student" || r === "staff"),
    };
  } catch {
    throw new AppError(401, "Invalid or expired token");
  }
}

/** Role-based access control: 403 if the signed-in user does not have one of the roles. */
export function requireRole(user: User, ...allowed: Role[]) {
  if (!user.roles.some((r) => allowed.includes(r))) {
    throw new AppError(403, `Requires role: ${allowed.join(" or ")}`);
  }
}
