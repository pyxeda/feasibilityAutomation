import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import type { Identity } from "../../shared/contracts";
import type { Env } from "../types";
import { AppError } from "../lib/errors";
type Verify = (token: string, env: Env) => Promise<JWTPayload>;
const verify: Verify = async (token, env) => {
  const issuer = `https://${env.CF_ACCESS_TEAM_DOMAIN}`;
  const { payload } = await jwtVerify(token, createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)), { audience: env.CF_ACCESS_AUD, issuer, algorithms: ["RS256"] });
  return payload;
};
export async function authenticate(request: Request, env: Env, verifyToken: Verify = verify): Promise<Identity> {
  const hostname = new URL(request.url).hostname;
  if (env.ENVIRONMENT === "local" && env.ALLOW_DEV_AUTH === "true" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    const email = z.string().email().safeParse(request.headers.get("X-Dev-Auth-Email") ?? "dev@schovia.work");
    if (!email.success) throw new AppError(401, "unauthorized", "Invalid local development identity.");
    return { email: email.data.toLowerCase(), displayName: request.headers.get("X-Dev-Auth-Name") ?? "Local developer", subject: `dev:${email.data.toLowerCase()}` };
  }
  if (!env.CF_ACCESS_AUD || env.CF_ACCESS_AUD.startsWith("REPLACE_") || !env.CF_ACCESS_TEAM_DOMAIN?.endsWith(".cloudflareaccess.com")) throw new AppError(503, "auth_unconfigured", "CAC sign-in is awaiting Cloudflare Access configuration.");
  const cookie = request.headers.get("Cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith("CF_Authorization="))?.slice("CF_Authorization=".length);
  const token = request.headers.get("Cf-Access-Jwt-Assertion") ?? cookie;
  if (!token) throw new AppError(401, "unauthorized", "Sign in with your Schovia account to continue.");
  try {
    const apiRequest=new URL(request.url).pathname.startsWith('/api/');
    const audiences=apiRequest&&env.CF_ACCESS_API_AUD?[env.CF_ACCESS_AUD,env.CF_ACCESS_API_AUD]:[env.CF_ACCESS_AUD];
    let payload:JWTPayload|undefined;
    for(const audience of audiences){try{payload=await verifyToken(token,{...env,CF_ACCESS_AUD:audience});break;}catch{}}
    if(!payload)throw new Error('Invalid Access assertion');
    if(!payload.email&&typeof payload.common_name==='string'){
      if(!apiRequest||!(env.CF_ACCESS_SERVICE_IDS??'').split(',').includes(payload.common_name))throw new Error('Service is not authorized');
      return {kind:'service',email:'service:'+payload.common_name,subject:payload.common_name,displayName:'API service'};
    }
    const email = z.string().email().parse(payload.email).toLowerCase();
    const subject = z.string().min(1).parse(payload.sub);
    const name = typeof payload.name === "string" ? payload.name : [payload.given_name, payload.family_name].filter((part) => typeof part === "string").join(" ");
    return { email, subject, displayName: name || email.split("@")[0].replace(/[._-]+/g, " ") };
  } catch { throw new AppError(401, "unauthorized", "Your sign-in session could not be verified. Sign in again."); }
}
