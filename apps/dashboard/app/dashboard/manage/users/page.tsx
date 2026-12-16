import { notFound } from "next/navigation";

import { auth, enabledSignInProviders } from "@/auth";
import { PendingLinksList } from "@/components/manage/users/PendingLinksList";
import { UsersPeoplePanel } from "@/components/manage/users/UsersPeoplePanel";
import { PageHeader } from "@/components/layout/PageHeader";
import { hasRecentAuth } from "@/lib/auth/recent-auth";
import { isLiteLLMConfigured } from "@/lib/litellm/client";
import { enabledOperations } from "@/lib/litellm/read-views";
import { managementAccessFor } from "@/lib/manage-access";
import { usersPageAccessFor } from "@/lib/manage-users-access";
import { pageMetadata } from "@/lib/nav";

import {
  stepUpWithCredentials,
  stepUpWithDevLogin,
  stepUpWithEntra,
} from "../../settings/step-up-actions";

// Design System - Management pages, Users (global readers only; slice B2,
// B2-7) and Management improvements, Users (D15). The h1 stays in the top
// bar. Which Add user steps and link controls render is resolved here, per
// request, from the effective roles (Rule 10.3, 50.3).
const nowSeconds = () => Math.floor(Date.now() / 1000);

export default async function UsersManagePage() {
  const session = await auth();
  const access = await managementAccessFor(session);
  if (!access.users) notFound();
  const page = await usersPageAccessFor(session, enabledSignInProviders.entra);
  if (!page) notFound();
  const litellmConfigured = await isLiteLLMConfigured();
  const enabled = litellmConfigured ? await enabledOperations() : [];
  const canCreate = enabled.includes("createUser");
  // RS1: the Reset spend row action needs the toggle and the link/write step.
  const canResetSpend = page.steps.link && enabled.includes("resetMemberSpend");
  const canSync = page.steps.link && enabled.includes("syncLiteLLMUsers");
  const recentAuth = hasRecentAuth(page.authTime, nowSeconds());
  return (
    <div className="flex flex-col gap-4">
      <PageHeader description="People, their teams and LiteLLM links." />
      <UsersPeoplePanel
        steps={page.steps}
        ownOid={page.ownOid}
        canCreate={canCreate}
        litellmConfigured={litellmConfigured}
        canResetSpend={canResetSpend}
        canSync={canSync}
        recentAuth={recentAuth}
        authMethod={page.authMethod}
        stepUp={{
          entra: stepUpWithEntra,
          credentials: stepUpWithCredentials,
          devLogin: stepUpWithDevLogin,
        }}
      />
      <PendingLinksList
        canRemove={page.steps.link}
        steps={page.steps}
        sso={enabledSignInProviders.entra}
        recentAuth={recentAuth}
        authMethod={page.authMethod}
        stepUp={{
          entra: stepUpWithEntra,
          credentials: stepUpWithCredentials,
          devLogin: stepUpWithDevLogin,
        }}
      />
    </div>
  );
}

export const metadata = pageMetadata("/dashboard/manage/users");
