import { Badge } from "@/components/ui/badge";

/** "Expertise wanted" chips on a peer-review item — the skills the submitter asked reviewers to have. */
export function ReviewerExpertise({
  skills,
  className,
}: {
  skills: { id: string; name: string }[];
  className?: string;
}) {
  if (skills.length === 0) return null;
  return (
    <div className={className}>
      <p className="mb-2 text-sm font-medium">Expertise wanted</p>
      <div className="flex flex-wrap gap-1.5">
        {skills.map((skill) => (
          <Badge key={skill.id} variant="info">
            {skill.name}
          </Badge>
        ))}
      </div>
    </div>
  );
}
