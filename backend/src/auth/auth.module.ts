import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
import { AuditLogModule } from "../audit-log/audit-log.module";
import { GeofenceModule } from "../geofence/geofence.module";
import { PassportModule } from "@nestjs/passport";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { PermissionsGuard } from "./guards/permissions.guard";
import { JWT_SECRET } from "./jwt-secret";
import { JwtStrategy } from "./strategies/jwt.strategy";
import { isE2eTestModeEnabled } from "./testing/e2e-test-mode";
import { OtpInspectorService } from "./testing/otp-inspector.service";
import { TestOnlyAuthController } from "./testing/test-only-auth.controller";

// Decided once, at module load, rather than per-request: a route this
// function excludes from `controllers`/`providers` below is never wired into
// Nest's router at all, not merely refused when called. See
// testing/e2e-test-mode.ts for the two conditions this requires.
const e2eTestMode = isE2eTestModeEnabled();

@Module({
  imports: [
    // Login/logout/failed-attempt rows are written from AuthService.
    AuditLogModule,
    // The location check on request-otp / verify-otp / switch-role.
    GeofenceModule,
    PassportModule.register({ defaultStrategy: "jwt" }),
    // No expiresIn: the token never expires by itself. The session behind it
    // does — on logout, admin revocation, or after SESSION_IDLE_LIMIT_MS
    // unused (auth/session.ts) — and the app logs out after 5 idle minutes
    // (frontend IdleLogout).
    JwtModule.register({
      // Resolved (and validated for production) once in ./jwt-secret.
      secret: JWT_SECRET,
    }),
  ],
  controllers: [AuthController, ...(e2eTestMode ? [TestOnlyAuthController] : [])],
  providers: [
    AuthService,
    JwtStrategy,
    // OtpInspectorService is a real dependency of AuthService (see its
    // constructor) but only actually provided in E2E test mode; everywhere
    // else the `@Optional()` injection there resolves to undefined and every
    // call site no-ops.
    ...(e2eTestMode ? [OtpInspectorService] : []),
    // Registered globally: every route requires a valid JWT unless marked @Public().
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Registered globally too; it's a no-op unless a route carries
    // @RequirePermissions(...) or @RequireRoles(...). @RequirePermissions
    // does a real DB lookup against Permission/RolePermission/
    // UserPermissionOverride (via the global PrismaModule).
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [AuthService],
})
export class AuthModule {}
