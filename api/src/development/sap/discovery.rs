use anyhow::{anyhow, bail, Context, Result};
use reqwest::Method;
use roxmltree::{Document, Node};
use std::collections::{BTreeMap, BTreeSet};

use super::{client::{escape_xml, session, with_query}, state::{SapAdtObjectSummary, SapAdtState}};

const SEARCH_ACCEPT: &str = "application/xml, text/xml, */*";
const PACKAGE_LIMIT: usize = 1000;

pub fn is_package(object_type: &str) -> bool {
    object_type == "DEVC" || object_type.starts_with("DEVC/")
}

pub fn normalize_package(package: &str) -> Result<String> {
    let package = package.trim().to_ascii_uppercase();
    if package.is_empty() || package.len() > 30 || !package.bytes().all(|value| value.is_ascii_alphanumeric() || matches!(value, b'_' | b'/' | b'$')) {
        bail!("Invalid SAP package name");
    }
    Ok(package)
}

fn attribute(node: Node<'_, '_>, names: &[&str]) -> Option<String> {
    names.iter().find_map(|name| node.attributes().find(|attribute| attribute.name() == *name).map(|attribute| attribute.value().trim().to_owned()).filter(|value| !value.is_empty()))
}

fn child(node: Node<'_, '_>, name: &str) -> Option<String> {
    node.children().find(|child| child.is_element() && child.tag_name().name() == name).and_then(|child| child.text()).map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned)
}

pub fn parse_package_tree_xml(xml: &str) -> Result<Vec<SapAdtObjectSummary>> {
    let document = Document::parse(xml).context("Invalid ADT repository XML")?;
    if document.descendants().any(|node| node.is_element() && matches!(node.tag_name().name(), "exception" | "exceptionInfo")) {
        bail!("ADT repository returned exception XML");
    }
    let root = document.root_element();
    let mut objects = BTreeMap::new();
    for node in document.descendants().filter(|node| node.is_element()) {
        let tag = node.tag_name().name();
        let object = if tag == "SEU_ADT_REPOSITORY_OBJ_NODE" {
            let Some(uri) = child(node, "OBJECT_URI").or_else(|| child(node, "OBJECT_VIT_URI")) else { continue; };
            let Some(object_type) = child(node, "OBJECT_TYPE") else { continue; };
            let name = child(node, "OBJECT_NAME").filter(|name| !name.contains('=')).or_else(|| child(node, "TECH_NAME").filter(|name| !name.contains('='))).unwrap_or_else(|| uri.rsplit('/').next().unwrap_or_default().to_ascii_uppercase());
            SapAdtObjectSummary { uri, name, object_type, package_name: child(node, "PACKAGE_NAME"), description: child(node, "DESCRIPTION"), source_uri: None }
        } else if matches!(tag, "objectReference" | "treeNode" | "node" | "objectNode") || (root.tag_name().name() == "packageTree" && node != root) {
            let Some(uri) = attribute(node, &["uri", "objectUri", "refUri", "resourceUri", "href"]) else { continue; };
            let Some(object_type) = attribute(node, &["type", "objectType", "nodeType"]) else { continue; };
            let Some(name) = attribute(node, &["name", "techName", "displayName"]) else { continue; };
            SapAdtObjectSummary { uri, name, object_type, package_name: attribute(node, &["packageName"]), description: attribute(node, &["description", "title"]), source_uri: attribute(node, &["sourceUri", "sourceResourceUri", "contentUri"]) }
        } else { continue; };
        objects.entry(object.uri.clone()).or_insert(object);
    }
    Ok(objects.into_values().collect())
}

fn repository_search(state: &mut SapAdtState, query: &str, package: Option<&str>, limit: usize) -> Result<Vec<SapAdtObjectSummary>> {
    let limit = limit.to_string();
    let mut params = vec![("operation", "quickSearch"), ("query", query), ("maxResults", limit.as_str())];
    if let Some(package) = package { params.push(("packageName", package)); }
    let endpoint = with_query("/sap/bc/adt/repository/informationsystem/search", &params)?;
    let response = session(state)?.request(Method::GET, &endpoint, SEARCH_ACCEPT, None, None, false)?.require_success("repository search")?;
    let document = Document::parse(&response.body).context("Invalid repository search XML")?;
    if document.root_element().tag_name().name() != "objectReferences" { bail!("Unexpected repository search document type"); }
    parse_package_tree_xml(&response.body)
}

fn direct_members(objects: Vec<SapAdtObjectSummary>, package: &str) -> Vec<SapAdtObjectSummary> {
    objects.into_iter().filter(|object| {
        object.package_name.as_deref().is_some_and(|owner| owner.eq_ignore_ascii_case(package)) && !(is_package(&object.object_type) && object.name.eq_ignore_ascii_case(package))
    }).collect()
}

fn parse_child_packages(xml: &str, parent: &str) -> Result<Vec<SapAdtObjectSummary>> {
    let document = Document::parse(xml).context("Invalid SAP node structure XML")?;
    if document.root_element().tag_name().name() != "abap" {
        bail!("Unexpected SAP node structure response");
    }
    let tree = document.descendants().find(|node| node.is_element() && node.tag_name().name() == "TREE_CONTENT").ok_or_else(|| anyhow!("SAP node structure response has no TREE_CONTENT"))?;
    let mut packages = BTreeMap::new();
    for node in tree.descendants().filter(|node| node.is_element() && node.tag_name().name() == "SEU_ADT_REPOSITORY_OBJ_NODE") {
        let Some(object_type) = child(node, "OBJECT_TYPE") else { continue; };
        if !is_package(&object_type) { continue; }
        let Some(name) = child(node, "OBJECT_NAME").filter(|name| !name.contains('=')).or_else(|| child(node, "TECH_NAME").filter(|name| !name.contains('='))) else { continue; };
        let name = normalize_package(&name)?;
        if name.eq_ignore_ascii_case(parent) { continue; }
        let mut url = reqwest::Url::parse("https://adt.invalid/sap/bc/adt/packages/")?;
        url.path_segments_mut().map_err(|_| anyhow!("Invalid package URI"))?.pop_if_empty().push(&name.to_ascii_lowercase());
        packages.insert(name.clone(), SapAdtObjectSummary {
            uri: url.path().to_owned(),
            name,
            object_type,
            package_name: Some(parent.to_owned()),
            description: child(node, "DESCRIPTION"),
            source_uri: None,
        });
    }
    Ok(packages.into_values().collect())
}

fn discover_child_packages(state: &mut SapAdtState, package: &str) -> Result<Vec<SapAdtObjectSummary>> {
    let endpoint = with_query("/sap/bc/adt/repository/nodestructure", &[("parent_name", package), ("parent_type", "DEVC/K"), ("withShortDescriptions", "true")])?;
    let response = session(state)?.request(Method::POST, &endpoint, "application/vnd.sap.as+xml", None, None, true)?.require_success("package hierarchy discovery")?;
    let packages = parse_child_packages(&response.body, package)?;
    let names = packages.iter().map(|item| item.name.as_str()).collect::<Vec<_>>();
    tracing::info!(package, child_count = packages.len(), children = ?names, "SAP package hierarchy resolved");
    Ok(packages)
}

fn package_contents(state: &mut SapAdtState, package: &str) -> Result<Vec<SapAdtObjectSummary>> {
    let children = discover_child_packages(state, package)?;
    let results = repository_search(state, "*", Some(package), PACKAGE_LIMIT)?;
    let returned_count = results.len();
    if returned_count >= PACKAGE_LIMIT { bail!("Repository search limit reached for package {}; completeness cannot be guaranteed", package); }
    let direct = direct_members(results, package).into_iter().filter(|object| !is_package(&object.object_type)).collect::<Vec<_>>();
    let direct_count = direct.len();
    let child_count = children.len();
    let mut objects = BTreeMap::new();
    for object in children.into_iter().chain(direct) {
        objects.entry(object.uri.clone()).or_insert(object);
    }
    tracing::info!(package, returned_count, direct_count, child_count, "SAP package contents resolved");
    Ok(objects.into_values().collect())
}

pub fn list_objects(state: &mut SapAdtState, package: &str, recursive: bool) -> Result<Vec<SapAdtObjectSummary>> {
    let mut pending = vec![normalize_package(package)?];
    let mut visited = BTreeSet::new();
    let mut objects = BTreeMap::new();
    while let Some(package) = pending.pop() {
        if !visited.insert(package.clone()) { continue; }
        if visited.len() > 256 { bail!("Package discovery exceeded its traversal limit"); }
        for object in package_contents(state, &package)? {
            if recursive && is_package(&object.object_type) {
                let child = normalize_package(&object.name)?;
                if !visited.contains(&child) { pending.push(child); }
            }
            objects.entry(object.uri.clone()).or_insert(object);
        }
    }
    tracing::info!(packages = visited.len(), object_count = objects.len(), recursive, "SAP package traversal completed");
    Ok(objects.into_values().collect())
}

pub fn search_objects(state: &mut SapAdtState, query: &str) -> Result<Vec<SapAdtObjectSummary>> {
    let query = query.trim();
    if query.is_empty() { bail!("Search query is required"); }
    repository_search(state, query, None, 200)
}

pub fn list_package_objects(state: &mut SapAdtState, package: &str, recursive: bool) -> Result<String> {
    let mut xml = String::from("<adtcore:objectReferences xmlns:adtcore='http://www.sap.com/adt/core'>");
    for object in list_objects(state, package, recursive)? {
        xml.push_str(&format!("<adtcore:objectReference adtcore:uri='{}' adtcore:name='{}' adtcore:type='{}' adtcore:packageName='{}' adtcore:description='{}'/>", escape_xml(&object.uri), escape_xml(&object.name), escape_xml(&object.object_type), escape_xml(object.package_name.as_deref().unwrap_or_default()), escape_xml(object.description.as_deref().unwrap_or_default())));
    }
    xml.push_str("</adtcore:objectReferences>");
    Ok(xml)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_package_containing_only_subpackages() {
        let xml = "<asx:abap xmlns:asx='http://www.sap.com/abapxml'><asx:values><DATA><TREE_CONTENT><SEU_ADT_REPOSITORY_OBJ_NODE><OBJECT_NAME>ZONES</OBJECT_NAME><OBJECT_TYPE>DEVC/K</OBJECT_TYPE><PACKAGE_NAME>ZONES</PACKAGE_NAME><EXPANDABLE>X</EXPANDABLE></SEU_ADT_REPOSITORY_OBJ_NODE></TREE_CONTENT></DATA></asx:values></asx:abap>";
        let packages = parse_child_packages(xml, "ZHVD").unwrap();
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].name, "ZONES");
        assert_eq!(packages[0].package_name.as_deref(), Some("ZHVD"));
        assert!(is_package(&packages[0].object_type));
    }

    #[test]
    fn resolves_empty_package_hierarchy() {
        let xml = "<asx:abap xmlns:asx='http://www.sap.com/abapxml'><asx:values><DATA><TREE_CONTENT/></DATA></asx:values></asx:abap>";
        assert!(parse_child_packages(xml, "ZHVD").unwrap().is_empty());
    }

    #[test]
    fn rejects_invalid_package_hierarchy() {
        assert!(parse_child_packages("<html/>", "ZHVD").is_err());
    }

    #[test]
    fn retains_direct_child_packages_without_including_unrelated_objects() {
        let xml = "<a:objectReferences xmlns:a='http://www.sap.com/adt/core'><a:objectReference a:uri='/sap/bc/adt/packages/zchild' a:name='ZCHILD' a:type='DEVC/K' a:packageName='ZROOT'/><a:objectReference a:uri='/sap/bc/adt/oo/classes/zcl_child' a:name='ZCL_CHILD' a:type='CLAS/OC' a:packageName='ZCHILD'/><a:objectReference a:uri='/sap/bc/adt/oo/classes/zcl_other' a:name='ZCL_OTHER' a:type='CLAS/OC' a:packageName='ZOTHER'/></a:objectReferences>";
        let objects = parse_package_tree_xml(xml).unwrap();
        let root = direct_members(objects.clone(), "ZROOT");
        assert_eq!(root.len(), 1);
        assert_eq!(root[0].name, "ZCHILD");
        assert!(is_package(&root[0].object_type));
        let child = direct_members(objects, "ZCHILD");
        assert_eq!(child.len(), 1);
        assert_eq!(child[0].name, "ZCL_CHILD");
    }
}
