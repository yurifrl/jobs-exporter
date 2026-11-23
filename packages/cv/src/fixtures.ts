// An invented CV in the two YAML shapes, for tests. Nothing here is a real
// person, company or project. The shapes, quoting and oddities follow the
// site's data files: unquoted and quoted bullets, a period with and without
// " to ", a year alone, a project with and without a link.

export const CV_YAML = `title: Platform Engineer
location: Nowhere Land
email: sam@example.com
linkedin: https://www.linkedin.com/in/sam-rivers
github: https://github.com/sam-rivers
languages: "English (fluent), Portuguese (native)"
content: "Platform engineer with ten years of building internal tooling: build systems, deploy pipelines and the CLIs people use every day. Led a small team at Brightloom."

proficiencies:
  title: Skills
  min_weight: 3
  items:
    - title: "Kubernetes"
      weight: 9
    - title: "Go"
      weight: 9
    - title: "Developer Experience"
      weight: 10
    - title: "Terraform"
      weight: 5
    - title: "Perl"
      weight: 2
    - title: "Rust"
      weight: 3

projects:
  title: Projects
  items:
    - title: Anvil CLI
      link: https://github.com/sam-rivers/anvil
      content: A command line tool that forges build plans.
      contents:
        - "Parses a plan file: YAML in, a task graph out"
        - Runs tasks in parallel with a shared cache
    - title: dotfiles
      content: "My shell setup, kept in a repo."
    - title: Quill
      link: https://example.com/quill
      contents:
        - "Tiny text editor for the terminal"

previous:
  title: Professional Experience
  items:
    - title: Staff Platform Engineer - Brightloom
      period: 02/2024 Present
      context: "A made-up maker of lamps, with a made-up platform team."
      contents:
        - "Tech lead of the platform team: set direction, review designs and mentor"
        - Cut the deploy pipeline from 30 minutes to 6 with remote caching
        - 'Wrote the "lamp-ctl" CLI used by 120 developers'
    - title: Senior Software Engineer - Quillbyte
      period: 11/2020 to 02/2024
      context: "A made-up note-taking company."
      contents:
        - Built the sync service in Go
    - title: Software Engineer - Ink & Co
      period: 2011 to 02/2017
      contents:
        - Built the first billing screens
    - title: Freelance Developer
      period: 2009 to 2011
`;

export const ARCHIVE_YAML = `# Ideas removed from the CV, kept for reference.

summaries:
  - title: Staff Engineer
    content: "Staff engineer across product and platform, with an eye on cost."

main_items:
  - title: Developer tooling
    content: Open-source author of Anvil CLI, a build planner.

bullets:
  - role: "Staff Platform Engineer - Brightloom"
    items:
      - "Built the lamp-ctl release pipeline: tags, notes and rollbacks"
      - Ran the incident review practice
  - role: "Senior Software Engineer - Quillbyte"
    items:
      - "Moved the sync service to a queue"
  - role: "Intern - Nowhere Labs"
    items:
      - "Wrote the lab inventory script"

projects:
    - title: Tiny Forge
      link: https://example.com/forge
      content: A toy build system.
    - title: Notes
      content: Private notes tooling.

# Drafts that were proposed but declined, kept as ideas.
declined_drafts:
  - why: "Removed: not backed by notes"
    content: "Led a security audit with a big consultancy"
  - why: "Declined; too vague"
    content: "Improved things a lot"
`;
