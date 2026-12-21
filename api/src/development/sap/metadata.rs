use anyhow::{anyhow, bail, Context, Result};
use reqwest::Url;
use roxmltree::{Document, Node};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::development::{content_revision, ObjectCapabilities, ObjectIdentity, ResourceCapabilities, ResourceDescriptor, ResourceIdentity, ResourceKind, ResolvedObject, ResolvedResource};

pub const SOURCE_RELATION: &str = "http://www.sap.com/adt/relations/source";
const CORE: &str = "http://www.sap.com/adt/core";
const ATOM: &str = "http://www.w3.org/2005/Atom";

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Relationship {
    pub relation: String,
    pub href: String,
    pub media_type: Option<String>,
    pub attributes: BTreeMap<String, String>,
    pub resolved_uri: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdtObjectBinding {
    pub metadata_uri: String,
    pub lock_uri: String,
    pub activation_uri: String,
    pub metadata_xml: String,
    pub relationships: Vec<Relationship>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdtResourceBinding {
    pub uri: String,
    pub content_type: String,
}

pub type AdtObject = ResolvedObject<AdtObjectBinding, AdtResourceBinding>;
pub type AdtResource = ResolvedResource<AdtResourceBinding>;

fn attr(node: Node<'_, '_>, name: &str) -> Option<String> {
    node.attributes().find(|attribute| attribute.name() == name).map(|attribute| attribute.value().trim().to_owned()).filter(|value| !value.is_empty())
}

fn core_attr(node: Node<'_, '_>, name: &str) -> Option<String> {
    node.attribute((CORE, name)).or_else(|| node.attribute(name)).map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned)
}

fn source_uri(node: Node<'_, '_>) -> Option<String> {
    attr(node, "sourceUri").or_else(|| attr(node, "contentUri"))
}

pub fn resolve_uri(base_url: &str, metadata_uri: &str, href: &str) -> Result<String> {
    let origin = Url::parse(base_url)?;
    let metadata = origin.join(metadata_uri)?;
    if metadata.origin() != origin.origin() || !metadata.path().starts_with("/sap/bc/adt/") {
        bail!("Invalid ADT metadata location");
    }
    if href.trim().is_empty() {
        bail!("Empty ADT relationship location");
    }
    let mut base = metadata.clone();
    let relative = href.strip_prefix("./").unwrap_or(href);
    if relative.starts_with("source/") || relative.starts_with("includes/") || relative == "source" {
        let path = format!("{}/", metadata.path().trim_end_matches('/'));
        base.set_path(&path);
        base.set_query(None);
    }
    let resolved = base.join(href)?;
    if resolved.origin() != origin.origin() || !resolved.path().starts_with("/sap/bc/adt/") || !resolved.username().is_empty() || resolved.password().is_some() || resolved.fragment().is_some() {
        bail!("Relationship location is outside the configured ADT service");
    }
    Ok(match resolved.query() { Some(query) => format!("{}?{}", resolved.path(), query), None => resolved.path().to_owned() })
}

fn relationships(root: Node<'_, '_>, base: &str, uri: &str) -> Vec<Relationship> {
    let mut links = root.descendants().filter(|node| node.is_element() && node.tag_name().name() == "link" && matches!(node.tag_name().namespace(), Some(ATOM) | None)).filter_map(|node| {
        let href = attr(node, "href")?;
        let attributes = node.attributes().map(|attribute| {
            let key = match attribute.namespace() { Some(namespace) => format!("{{{}}}{}", namespace, attribute.name()), None => attribute.name().to_owned() };
            (key, attribute.value().to_owned())
        }).collect();
        Some(Relationship { relation: attr(node, "rel").unwrap_or_default(), media_type: attr(node, "type"), resolved_uri: resolve_uri(base, uri, &href).ok(), href, attributes })
    }).collect::<Vec<_>>();
    links.sort_by(|left, right| (&left.relation, &left.href, &left.media_type, &left.attributes).cmp(&(&right.relation, &right.href, &right.media_type, &right.attributes)));
    links.dedup();
    links
}

fn known_role(value: &str) -> Option<(&'static str, ResourceKind)> {
    match value.trim().to_ascii_lowercase().as_str() {
        "source" | "main" => Some(("main", ResourceKind::Source)),
        "definitions" | "locals_def" => Some(("locals_def", ResourceKind::Definition)),
        "implementations" | "locals_imp" => Some(("locals_imp", ResourceKind::Implementation)),
        "macros" => Some(("macros", ResourceKind::Include)),
        "testclasses" | "test_classes" => Some(("testclasses", ResourceKind::Test)),
        _ => None,
    }
}

fn declared_role(value: &str) -> (String, ResourceKind) {
    if let Some((key, kind)) = known_role(value) {
        return (key.into(), kind);
    }
    let normalized = value.trim().to_ascii_lowercase();
    let slug = normalized.chars().map(|character| if character.is_ascii_alphanumeric() { character } else { '_' }).collect::<String>();
    let digest = content_revision(&normalized);
    (format!("include_{}_{}", slug.chars().take(40).collect::<String>(), &digest[..12]), ResourceKind::Include)
}

fn uri_role(uri: &str) -> Option<(String, ResourceKind)> {
    let path = uri.split('?').next()?.trim_end_matches('/');
    let (parent, name) = path.rsplit_once('/')?;
    if parent.ends_with("/source") || parent.ends_with("/includes") || name == "source" {
        known_role(name).map(|(key, kind)| (key.to_owned(), kind))
    } else {
        None
    }
}

pub fn supported_media(value: &str) -> bool {
    matches!(value.split(';').next().unwrap_or_default().trim().to_ascii_lowercase().as_str(), "text/plain" | "text/x-abap")
}

fn insert_resource(resources: &mut BTreeMap<String, AdtResource>, identity: &ObjectIdentity, key: String, kind: ResourceKind, uri: String, media: String) -> Result<()> {
    if let Some(existing) = resources.get(&key) {
        if existing.binding.uri != uri {
            bail!("Ambiguous resource binding for {}:{}", identity.name, key);
        }
        return Ok(());
    }
    if resources.values().any(|resource| resource.binding.uri == uri) {
        bail!("Resource location is assigned to multiple identities");
    }
    let extension = if identity.object_type.starts_with("DDLS/") { "asddls" } else { "abap" };
    resources.insert(key.clone(), ResolvedResource {
        descriptor: ResourceDescriptor { identity: ResourceIdentity { object: identity.clone(), key: key.clone() }, kind, path: format!("{}.{}", key, extension), capabilities: ResourceCapabilities { read: true, write: true } },
        binding: AdtResourceBinding { uri, content_type: media },
    });
    Ok(())
}

pub fn parse_metadata(base_url: &str, metadata_uri: &str, xml: &str) -> Result<AdtObject> {
    let document = Document::parse(xml).context("Invalid ADT metadata XML")?;
    let root = document.root_element();
    let metadata_uri = resolve_uri(base_url, metadata_uri, metadata_uri)?;
    let package = core_attr(root, "packageName").or_else(|| root.children().find(|node| node.is_element() && node.tag_name().name() == "packageRef").and_then(|node| core_attr(node, "name"))).ok_or_else(|| anyhow!("ADT metadata has no package identity"))?;
    let identity = ObjectIdentity {
        provider: "sap_adt".into(),
        namespace: package.to_ascii_uppercase(),
        object_type: core_attr(root, "type").ok_or_else(|| anyhow!("ADT metadata has no object type"))?.to_ascii_uppercase(),
        name: core_attr(root, "name").ok_or_else(|| anyhow!("ADT metadata has no object name"))?.to_ascii_uppercase(),
    };
    identity.validate()?;
    let links = relationships(root, base_url, &metadata_uri);
    let mut resources = BTreeMap::new();
    if let Some(href) = source_uri(root) {
        insert_resource(&mut resources, &identity, "main".into(), ResourceKind::Source, resolve_uri(base_url, &metadata_uri, &href)?, "text/plain".into())?;
    }
    for node in root.descendants().filter(|node| node.is_element() && *node != root) {
        let Some(include_type) = attr(node, "includeType") else { continue; };
        let href = source_uri(node).or_else(|| node.children().find(|child| child.is_element() && child.tag_name().name() == "link" && attr(*child, "rel").as_deref() == Some(SOURCE_RELATION)).and_then(|child| attr(child, "href")));
        let Some(href) = href else { continue; };
        let (key, kind) = declared_role(&include_type);
        insert_resource(&mut resources, &identity, key, kind, resolve_uri(base_url, &metadata_uri, &href)?, "text/plain".into())?;
    }
    for link in &links {
        if link.relation != SOURCE_RELATION {
            continue;
        }
        let media = link.media_type.as_deref().unwrap_or("text/plain");
        if !supported_media(media) {
            continue;
        }
        let uri = link.resolved_uri.as_deref().ok_or_else(|| anyhow!("Invalid advertised source binding"))?;
        if resources.values().any(|resource| resource.binding.uri == uri) {
            continue;
        }
        let role = link.attributes.get("includeType").or_else(|| link.attributes.get("name")).map(|value| declared_role(value)).or_else(|| uri_role(uri));
        let Some((key, kind)) = role else { continue; };
        if uri.contains('?') && !link.attributes.contains_key("includeType") && !link.attributes.contains_key("name") {
            continue;
        }
        insert_resource(&mut resources, &identity, key, kind, uri.to_owned(), media.to_owned())?;
    }
    let has_source = !resources.is_empty();
    let object = ResolvedObject {
        identity,
        capabilities: ObjectCapabilities { validate: has_source, activate: has_source },
        binding: AdtObjectBinding { metadata_uri: metadata_uri.clone(), lock_uri: metadata_uri.clone(), activation_uri: metadata_uri, metadata_xml: xml.to_owned(), relationships: links },
        resources: resources.into_values().collect(),
    };
    object.validate()?;
    Ok(object)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metadata(links: &str) -> String {
        format!("<class xmlns:a='http://www.sap.com/adt/core' xmlns:atom='http://www.w3.org/2005/Atom' a:name='ZCL_TEST' a:type='CLAS/OC'><a:packageRef a:name='ZTEST'/>{}</class>", links)
    }

    #[test]
    fn arbitrary_declared_include_identity_is_independent_of_uri() {
        let first = metadata("<include includeType='custom_include' sourceUri='/sap/bc/adt/old/include'/>");
        let second = metadata("<include includeType='custom_include' sourceUri='/sap/bc/adt/new/include'/>");
        let first = parse_metadata("https://sap.example", "/sap/bc/adt/object", &first).unwrap();
        let second = parse_metadata("https://sap.example", "/sap/bc/adt/object", &second).unwrap();
        assert_eq!(first.resources[0].descriptor, second.resources[0].descriptor);
        assert_ne!(first.resources[0].binding, second.resources[0].binding);
    }

    #[test]
    fn unknown_relationship_is_preserved_without_becoming_writable() {
        let xml = metadata("<atom:link rel='custom:documentation' href='documentation' type='application/xml'/>");
        let object = parse_metadata("https://sap.example", "/sap/bc/adt/object", &xml).unwrap();
        assert_eq!(object.binding.relationships.len(), 1);
        assert!(object.resources.is_empty());
    }

    #[test]
    fn external_source_binding_fails() {
        let xml = metadata("<atom:link rel='http://www.sap.com/adt/relations/source' href='https://other.example/sap/bc/adt/source/main'/>");
        assert!(parse_metadata("https://sap.example", "/sap/bc/adt/object", &xml).is_err());
    }
}
