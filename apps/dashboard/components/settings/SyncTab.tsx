import { FieldHelp } from "@/components/display/FieldHelp";
import { DataRetention } from "@/components/settings/DataRetention";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { SyncStatusPanel } from "@/components/settings/SyncStatusPanel";
import { TagCoverage } from "@/components/settings/TagCoverage";

// Sync and data tab (Design System "Settings Page", unit D). The sync panel
// carries its own boundary.
export function SyncTab({
  retentionDays,
  retentionSource,
}: {
  retentionDays?: number;
  retentionSource?: "file" | "default";
}) {
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Sync status</h2>
        <SyncStatusPanel />
      </section>
      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-1">
          <h2 className="text-base font-semibold">Tag coverage</h2>
          <FieldHelp field="Tag coverage">
            Measures how much usage goes through inference profiles that carry a
            service tag, not whether Cost Explorer tags are activated.
          </FieldHelp>
        </div>
        <TagCoverage />
      </section>
      <SettingsSection
        heading="Data retention"
        title="the data retention policy"
      >
        <DataRetention days={retentionDays} source={retentionSource} />
      </SettingsSection>
    </div>
  );
}
