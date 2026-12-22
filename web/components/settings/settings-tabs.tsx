"use client";

import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function SettingsTabs({
  defaultTab,
  pendingPrivacyCount,
  unacknowledgedConductCount,
  passwordContent,
  emailContent,
  privacyContent,
  appsContent,
  conductContent,
}: {
  defaultTab: string;
  pendingPrivacyCount: number;
  unacknowledgedConductCount: number;
  passwordContent: ReactNode;
  emailContent: ReactNode;
  privacyContent: ReactNode;
  appsContent: ReactNode;
  conductContent: ReactNode | null;
}) {
  return (
    <Tabs defaultValue={defaultTab}>
      {/* Wraps onto a second row on narrow phones now that there are 4–5 tabs. */}
      <TabsList className="h-auto flex-wrap justify-start">
        <TabsTrigger value="password">Change Password</TabsTrigger>
        <TabsTrigger value="email">Change Email</TabsTrigger>
        <TabsTrigger value="privacy" className="gap-1.5">
          Privacy Control
          {pendingPrivacyCount > 0 && (
            <Badge variant="warning" className="px-1.5 py-0">
              {pendingPrivacyCount}
            </Badge>
          )}
        </TabsTrigger>
        <TabsTrigger value="apps">AI Apps</TabsTrigger>
        {conductContent && (
          <TabsTrigger value="conduct" className="gap-1.5">
            Conduct
            {unacknowledgedConductCount > 0 && (
              <Badge variant="danger" className="px-1.5 py-0">
                {unacknowledgedConductCount}
              </Badge>
            )}
          </TabsTrigger>
        )}
      </TabsList>

      <TabsContent value="password">{passwordContent}</TabsContent>
      <TabsContent value="email">{emailContent}</TabsContent>
      <TabsContent value="privacy">{privacyContent}</TabsContent>
      <TabsContent value="apps">{appsContent}</TabsContent>
      {conductContent && <TabsContent value="conduct">{conductContent}</TabsContent>}
    </Tabs>
  );
}
