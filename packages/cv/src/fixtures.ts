// An invented CV in the two YAML shapes, for tests. Nothing here is a real
// person, company or project. The shapes, quoting and oddities follow the
// site's data files: unquoted and quoted bullets, a period with and without
// " to ", a year alone, a project with and without a link.

export const CV_YAML = `title: Platform Engineer
location: Nowhere Land
phone: "+1 555 0100"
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

// What the CV format holds beyond what the site shows: more summaries,
// highlights, a note on an entry and on a bullet, a declined draft as a
// bullet with a note. Roles match the ones in CV_YAML, bar the intern.
export const EXTRAS_YAML = `# Ideas removed from the CV, kept for reference.

summaries:
  - title: Staff Engineer
    content: "Staff engineer across product and platform, with an eye on cost."

highlights:
  - title: Developer tooling
    content: Open-source author of Anvil CLI, a build planner.

projects:
  title: Projects
  items:
    - title: Tiny Forge
      link: https://example.com/forge
      content: A toy build system.
    - title: Notes
      content: Private notes tooling.
      note: Kept for a rainy day

previous:
  title: Professional Experience
  items:
    - title: Staff Platform Engineer - Brightloom
      contents:
        - "Built the lamp-ctl release pipeline: tags, notes and rollbacks"
        - text: Ran the incident review practice
          note: Say "blameless" in the interview
    - title: Senior Software Engineer - Quillbyte
      contents:
        - "Moved the sync service to a queue"
    - title: Intern - Nowhere Labs
      period: 2008
      contents:
        - "Wrote the lab inventory script"
    - title: Declined drafts
      contents:
        - text: Led a security audit with a big consultancy
          note: "Removed: not backed by notes"
        - text: Improved things a lot
          note: Declined; too vague
`;

// A site file as a person formats it by hand, for writing onto an existing
// file: some strings double-quoted and some plain, a blank line between the
// top-level sections, a comment, text with ": " and an en dash.
export const SITE_YAML = `title: Platform Engineer
location: Nowhere Land
email: sam@example.com
github: https://github.com/sam-rivers
languages: "English (fluent), Portuguese (native)"
content: "Platform engineer with ten years of building internal tooling: build systems, deploy pipelines and CLIs."

# Skills lighter than min_weight are hidden by the template.
proficiencies:
  title: Skills
  min_weight: 3
  items:
    - title: "Kubernetes"
      weight: 9
    - title: "Go"
      weight: 9
    - title: "Terraform"
      weight: 5

projects:
  title: Projects
  items:
    - title: Anvil CLI
      link: https://github.com/sam-rivers/anvil
      content: A command line tool that forges build plans.
      contents:
        - "Parses a plan file: YAML in, a task graph out"
        - Runs tasks in parallel with a shared cache
    - title: Quill
      link: https://example.com/quill
      contents:
        - "Tiny text editor for the terminal"

previous:
  title: Professional Experience
  items:
    - title: Staff Platform Engineer - Brightloom
      period: 02/2024 to Present
      context: "A made-up maker of lamps – with a made-up platform team."
      contents:
        - "Tech lead of the platform team: set direction, review designs and mentor"
        - Cut the deploy pipeline from 30 minutes to 6 with remote caching
        - 'Wrote the "lamp-ctl" CLI used by 120 developers'
    - title: Senior Software Engineer - Quillbyte
      period: 11/2020 to 02/2024
      context: A made-up note-taking company.
      contents:
        - Built the sync service in Go
    - title: Freelance Developer
      period: 2009
`;
